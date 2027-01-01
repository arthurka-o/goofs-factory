"""Exercise the host receiver with a disposable Postgres, real API and local transport."""

from contextlib import closing
import hashlib
import http.client
import importlib.util
import io
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
import time
import urllib.request
import zipfile

root = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location("receiver", root / "scripts/deploy-server.py")
receiver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(receiver)
bundle = root / "target/server-release"
docker = shutil.which("docker") or "podman"
image = "docker.io/library/postgres@sha256:a14efa697bb582f59212a4f2005ba9429e8d5d1211c0473420c5355b81413006"
password = secrets.token_hex()
sha = "a" * 40
api = None
activations = []


def stop():
    if api:
        api.terminate()
        api.wait(timeout=10)


def compose(*args, **kwargs):
    global api, origin
    if args[:3] == ("exec", "-T", "db"):
        return subprocess.run([docker, "exec", "-i", container, *args[3:]], check=True, **kwargs)
    if args[:3] == ("exec", "-T", "api"):
        return subprocess.run(["sha256sum", f"/proc/{api.pid}/exe"], check=True, **kwargs)
    if args[0] == "stop" and args[-1] == "api":
        stop()
        return
    assert args[0] == "up" and "--no-deps" in args and args[-1] == "api"
    stop()
    version = Path(".env").read_text().strip().split("=")[1]
    activations.append(version)
    api = start_api(version)
    origin = json.loads(api.stdout.readline())["url"]


def start_api(version):
    env = {"DATABASE_URL": url, "LLM_PROVIDER": "opencode-go", "BETA_INFERENCE_ENABLED": "true",
           "RESERVATION_TTL_SECONDS": "30", "GATEWAY_FAKE_DELAY_MS": "6000"}
    return subprocess.Popen([f"releases/{version}/goofs-server", "--bind", "127.0.0.1:0",
                             "--test-mode", "--print-ready"], env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)


def wait_for_entries(condition, expected):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        if int(receiver.db(f"SELECT count(*) FROM usage_ledger WHERE {condition}")) == expected:
            return
        time.sleep(.1)
    raise AssertionError(f"Expected {expected} entries matching {condition}")


def check_reservations():
    token = secrets.token_hex(32)
    digest = hashlib.sha256(token.encode()).hexdigest()
    now = int(time.time() * 1000)
    # Simulate elapsed time at insertion so the ledger stays append-only.
    receiver.db(f"""
        CREATE FUNCTION fixture_age() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.request_id IN ('abandoned','late') THEN
            NEW.created_at_ms := NEW.created_at_ms - 7200000;
          ELSIF NEW.request_id = 'active' AND NEW.kind = 'reserve' THEN
            NEW.created_at_ms := NEW.created_at_ms - 180000;
          END IF;
          RETURN NEW;
        END $$;
        CREATE TRIGGER fixture_age BEFORE INSERT ON usage_ledger
          FOR EACH ROW EXECUTE FUNCTION fixture_age();
        INSERT INTO accounts (id,plan,subscription_status,created_at_ms,updated_at_ms)
          VALUES ('twitch:82','pro','active',{now},{now});
        INSERT INTO beta_invites (code_hash,account_id,twitch_login,claimed_at_ms)
          VALUES ('{digest}','twitch:82','tester',{now});
        INSERT INTO sessions (id,account_id,token_hash,created_at_ms,expires_at_ms)
          VALUES ('fixture','twitch:82','{digest}',{now},{now + 3600000});
        INSERT INTO usage_ledger (entry_id,account_id,request_id,idempotency_key,kind,
          reservation_id,operation,model,units,amount_micro_cents,reason,created_at_ms)
        VALUES ('abandoned','twitch:82','abandoned','request-abandoned','reserve','abandoned',
          'llm.complete','fixture',10,1234,'beta_go',{now})
    """)
    assert not receiver.idle()
    receiver.activate(sha)
    wait_for_entries("reservation_id='abandoned'", 2)
    assert receiver.db("""
        SELECT kind,units,amount_micro_cents,reason FROM usage_ledger
        WHERE reservation_id='abandoned' AND kind<>'reserve'
    """) == b"settle|10|1234|expired"
    assert receiver.idle()

    def request(name):
        conn = http.client.HTTPConnection(origin.removeprefix("http://"), timeout=20)
        payload = {"requestId": name, "idempotencyKey": "request-" + name, "operation": "llm.complete",
                   "model": "default", "maxTokens": 128, "input": {"_tag": "llm.complete",
                   "messages": [{"role": "user", "content": "fixture_delayed_completion"}]}}
        conn.request("POST", "/v1/gateway", json.dumps(payload),
                     {"authorization": "Bearer " + token, "content-type": "application/json"})
        return conn

    with closing(request("abandoned")) as duplicate:
        assert duplicate.getresponse().status == 409
    with closing(request("active")) as active, closing(request("late")) as late:
        wait_for_entries("kind='reserve'", 3)
        replica = start_api(sha)
        try:
            assert replica.stdout.readline()
            wait_for_entries("request_id='late' AND reason='expired'", 1)
            assert receiver.db("SELECT kind FROM usage_ledger WHERE request_id='active'") == b"reserve"
            assert not receiver.idle(), "the active call is older than the recent-activity window"
            for conn in (active, late):
                response = conn.getresponse()
                assert response.status == 200, response.status
            assert receiver.db("""
                SELECT request_id,reason FROM usage_ledger WHERE kind='settle' ORDER BY request_id
            """) == b"abandoned|expired\nactive|completed\nlate|expired"
            assert receiver.db("SELECT request_id FROM usage_ledger WHERE kind='refund'") == b"active"
            assert not receiver.idle(), "recent activity blocks rollout after settlement"
        finally:
            replica.terminate()
            replica.wait(timeout=10)


def github(path):
    if path == "actions/artifacts/1":
        return {"name": "goofs-server-1", "workflow_run": {"id": 2},
                "digest": "sha256:" + hashlib.sha256(archive).hexdigest()}
    if path == "actions/runs/2":
        return {"head_sha": sha, "path": ".github/workflows/check.yml", "head_branch": branch,
                "head_repository": {"full_name": receiver.REPO}, "event": "push"}
    assert path == "git/ref/heads/master"
    return {"object": {"sha": head}}


def attempt(expected, data):
    try:
        receiver.deploy(*receiver.receive("1", io.BytesIO(data)))
    except receiver.Refused as error:
        assert expected and expected in str(error), error
    else:
        assert not expected, expected


with tempfile.TemporaryDirectory() as work:
    os.chdir(work)
    Path("private").mkdir()
    Path("backups").mkdir()
    Path("private/api-origin").write_text("https://example.test")
    Path(".env").write_text("VERSION=01234567\n")
    Path("releases/01234567").mkdir(parents=True)
    shutil.copy2(root / "target/goofs-server-v4", "releases/01234567/goofs-server")
    with zipfile.ZipFile("server.zip", "w") as z:
        for path in bundle.iterdir():
            z.write(path, path.name)
    archive = Path("server.zip").read_bytes()
    receiver.github = github
    receiver.run = compose
    remote = urllib.request.urlopen

    def local(request, **kwargs):
        assert request.startswith("https://example.test/")
        try:
            response = remote(request.replace("https://example.test", origin), **kwargs)
        except urllib.error.HTTPError as error:
            error.url = request
            raise
        response.url = request
        return response

    container = subprocess.check_output([
        docker, "run", "--rm", "-d", "-p", "127.0.0.1::5432", "-e", "POSTGRES_DB=goofs",
        "-e", f"POSTGRES_PASSWORD={password}", image,
    ], text=True).strip()
    try:
        port = subprocess.check_output([docker, "port", container, "5432/tcp"], text=True).strip().split(":")[-1]
        url = f"postgres://postgres:{password}@127.0.0.1:{port}/goofs"
        for _ in range(100):
            if not subprocess.call([docker, "exec", container, "pg_isready", "-h", "127.0.0.1",
                                    "-U", "postgres", "-d", "goofs"], stdout=subprocess.DEVNULL):
                break
            time.sleep(.2)
        receiver.activate("01234567")
        assert receiver.history() == b"1,2,3,4"
        receiver.db("CREATE TABLE sentinel AS SELECT 42 AS value")
        receiver.db("""
            INSERT INTO accounts (id,created_at_ms,updated_at_ms) VALUES ('fixture',1,1);
            INSERT INTO beta_reports (account_id,report_id,kind,message,created_at_ms)
              VALUES ('fixture',gen_random_uuid(),'feedback','before',extract(epoch FROM now())*1000)
        """)
        branch = "feature"
        attempt("master", archive)
        branch = "master"
        attempt("digest", archive + b"x")
        Path("private/approved-schema").write_text("unapproved")
        attempt("Schema review", archive)
        shutil.copyfile(bundle / "schema", "private/approved-schema")
        urllib.request.urlopen = local
        head = "b" * 40
        attempt("", archive)
        assert activations == ["01234567"]
        head = sha
        healthy = receiver.healthy

        def fail_after_write(version, expected, endpoint):
            assert healthy(version, expected, endpoint)
            if version != sha:
                return True
            receiver.db("""
                INSERT INTO beta_reports (account_id,report_id,kind,rating,created_at_ms)
                  VALUES ('fixture',gen_random_uuid(),'feedback','{"verdict":"loved"}',extract(epoch FROM now())*1000)
            """)
            return False

        receiver.healthy = fail_after_write
        attempt("previous API restored", archive)
        assert activations == ["01234567", sha, "01234567"]
        assert receiver.history() == b"1,2,3,4"
        assert not Path("private/pending-rollout").exists()
        reports = "SELECT coalesce(message,rating->>'verdict') FROM beta_reports ORDER BY created_at_ms"
        assert receiver.db(reports) == b"before\nloved"
        first_backup, = Path("backups").glob("goofs-before-api-*.dump")
        receiver.healthy = healthy
        attempt("", archive)
        attempt("", archive)
        assert activations == ["01234567", sha, "01234567", sha]
        assert receiver.history() == b"1,2,3,4,5"
        assert receiver.db(reports) == b"before\nloved"
        assert receiver.db("SELECT value FROM sentinel") == b"42"
        assert receiver.idle()
        check_reservations()
        receiver.db("CREATE DATABASE recovery")
        with first_backup.open("rb") as dump:
            compose("exec", "-T", "db", "pg_restore", "-e", "-U", "postgres", "-d", "recovery", stdin=dump)
        assert compose("exec", "-T", "db", "psql", "-U", "postgres", "-d", "recovery",
                       "-Atc", "SELECT value FROM sentinel; SELECT message FROM beta_reports; "
                       "SELECT max(version) FROM goofs_schema_migrations",
                       stdout=subprocess.PIPE).stdout.strip() == b"42\nbefore\n4"
        print("Rollback, deployment, no-op and database restore passed.")
    finally:
        stop()
        subprocess.run([docker, "stop", "-t", "5", container], check=True, stdout=subprocess.DEVNULL)
