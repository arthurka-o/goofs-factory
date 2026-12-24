"""Exercise the host receiver with a disposable Postgres, real API and local transport."""

import hashlib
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
    assert args[0] == "up" and "--no-deps" in args and args[-1] == "api"
    stop()
    version = Path(".env").read_text().strip().split("=")[1]
    activations.append(version)
    api = subprocess.Popen([f"releases/{version}/goofs-server", "--bind", "127.0.0.1:0",
                            "--test-mode", "--print-ready"], env={"DATABASE_URL": url},
                           stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    origin = json.loads(api.stdout.readline())["url"]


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
    shutil.copytree(bundle, "releases/01234567")
    Path("releases/01234567/inputs").unlink()
    with zipfile.ZipFile("server.zip", "w") as z:
        for path in bundle.iterdir():
            z.write(path, path.name)
    archive = Path("server.zip").read_bytes()
    receiver.github = github
    receiver.run = compose
    remote = urllib.request.urlopen

    def local(request, **kwargs):
        assert request.startswith("https://example.test/")
        if activations[-1] == sha and fail:
            raise OSError("isolated candidate failed")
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
        receiver.db("CREATE TABLE sentinel AS SELECT 42 AS value")
        branch = "feature"
        attempt("master", archive)
        branch = "master"
        attempt("digest", archive + b"x")
        Path("private/approved-schema").write_text("unapproved")
        attempt("Schema review", archive)
        shutil.copyfile(bundle / "schema", "private/approved-schema")
        urllib.request.urlopen = local
        head = "b" * 40
        fail = False
        attempt("", archive)
        assert activations == ["01234567"]
        head = sha
        fail = True
        attempt("previous API restored", archive)
        assert activations == ["01234567", sha, "01234567"]
        fail = False
        attempt("", archive)
        attempt("", archive)
        assert activations == ["01234567", sha, "01234567", sha]
        assert receiver.db("SELECT value FROM sentinel") == b"42"
        assert receiver.idle()
        receiver.db("""
            INSERT INTO usage_ledger (entry_id,account_id,request_id,idempotency_key,kind,
              reservation_id,operation,model,units,amount_micro_cents,created_at_ms)
            SELECT 'busy',id,'request','key','reserve','busy','llm.complete','fixture',1,1,
              (extract(epoch from now())*1000)::bigint FROM accounts LIMIT 1
        """)
        assert not receiver.idle()
        receiver.db("CREATE DATABASE recovery")
        with next(Path("backups").glob("goofs-before-api-*.dump")).open("rb") as dump:
            compose("exec", "-T", "db", "pg_restore", "-e", "-U", "postgres", "-d", "recovery", stdin=dump)
        assert compose("exec", "-T", "db", "psql", "-U", "postgres", "-d", "recovery",
                       "-Atc", "SELECT value FROM sentinel", stdout=subprocess.PIPE).stdout.strip() == b"42"
        print("Rollback, deployment, no-op and database restore passed.")
    finally:
        stop()
        subprocess.run([docker, "stop", "-t", "5", container], check=True, stdout=subprocess.DEVNULL)
