#!/usr/bin/env python3
"""Installed separately as an SSH forced command; run from the private Compose directory."""

import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile

REPO = "arthurka-o/goofs-factory"
LIMIT = 64 * 1024 * 1024
COMPOSE = ["docker", "compose"]
PRIVATE = Path("private")
ENV = Path(".env")
RELEASES = Path("releases")


class Refused(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise Refused(reason)


def github(route):
    url = f"https://api.github.com/repos/{REPO}/{route}"
    with urllib.request.urlopen(url, timeout=15) as response:
        return json.load(response)


def receive(number, stream):
    require(re.fullmatch(r"[1-9][0-9]{0,19}", number), "Expected an artifact ID")
    artifact = github(f"actions/artifacts/{number}")
    run = github(f"actions/runs/{artifact['workflow_run']['id']}")
    require(run["path"] == ".github/workflows/check.yml"
            and run["event"] in ("push", "workflow_dispatch")
            and run["head_repository"]["full_name"] == REPO
            and run["head_branch"] == "master"
            and re.fullmatch(r"goofs-server-[0-9]+", artifact["name"]),
            "Only master server builds from check.yml are eligible")
    data = stream.read(LIMIT + 1)
    require(len(data) <= LIMIT and artifact["digest"] == "sha256:" + hashlib.sha256(data).hexdigest(),
            "Archive does not match GitHub's artifact digest")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        require(sorted(archive.namelist()) == ["goofs-server", "inputs", "schema"]
                and sum(item.file_size for item in archive.infolist()) <= LIMIT, "Unexpected archive")
        fingerprint = archive.read("inputs").decode().strip()
        schema = archive.read("schema").decode().strip()
        require(re.fullmatch("[a-f0-9]{64}", fingerprint), "Invalid server fingerprint")
        require(schema == (PRIVATE / "approved-schema").read_text().strip(),
                "Schema review required; production unchanged")
        return run["head_sha"], fingerprint, archive.read("goofs-server")


def run(*args, **kwargs):
    return subprocess.run([*COMPOSE, *args], check=True, timeout=150,
                          stderr=subprocess.PIPE, **kwargs)


def db(sql):
    return run("exec", "-T", "db", "psql", "-XAt", "-v", "ON_ERROR_STOP=1",
               "-U", "postgres", "-d", "goofs", "-c", sql, stdout=subprocess.PIPE).stdout.strip()


def idle():
    return db("""
        SELECT NOT EXISTS (
          SELECT FROM usage_ledger r
          WHERE r.operation='llm.complete' AND (
            r.created_at_ms >= extract(epoch from now())*1000 - 120000 OR
            (r.kind='reserve' AND NOT EXISTS (
              SELECT FROM usage_ledger s WHERE s.kind='settle' AND s.reservation_id=r.reservation_id
            ))
          )
        )
    """) == b"t"


def history():
    if db("SELECT to_regclass('goofs_schema_migrations') IS NULL") == b"t":
        return b"legacy"
    return db("SELECT string_agg(version::text, ',' ORDER BY version) FROM goofs_schema_migrations")


def backup():
    directory = Path(tempfile.mkdtemp(prefix="before-api-", dir=PRIVATE))
    shutil.copyfile(ENV, directory / "previous")
    # The nightly backup job rotates goofs-*.dump, including rollout snapshots.
    snapshot = Path("backups") / f"goofs-{directory.name}.dump"
    with tempfile.NamedTemporaryFile(dir=snapshot.parent) as dump:
        run("exec", "-T", "db", "pg_dump", "--no-owner", "--no-acl", "-Fc",
            "-U", "postgres", "goofs", stdout=dump)
        dump.seek(0)
        run("exec", "-T", "db", "pg_restore", "--list", stdin=dump, stdout=subprocess.DEVNULL)
        os.fsync(dump.fileno())
        os.link(dump.name, snapshot)
    (directory / "snapshot").write_text(str(snapshot))
    return directory


def activate(version):
    temp = PRIVATE / "next-version"
    temp.write_text(f"VERSION={version}\n")
    temp.replace(ENV)
    run("up", "-d", "--no-deps", "--pull", "never", "--timeout", "120", "api",
        stdout=subprocess.DEVNULL)


def healthy(version, expected, origin):
    digest = hashlib.sha256((RELEASES / version / "goofs-server").read_bytes()).hexdigest()
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        try:
            actual = run("exec", "-T", "api", "sha256sum", "/goofs-server", stdout=subprocess.PIPE)
            if actual.stdout.decode().split()[0] == digest and history() == expected:
                with urllib.request.urlopen(origin + "/healthz", timeout=5) as response:
                    ok = response.geturl() == origin + "/healthz" and json.load(response)["ok"] is True
                if ok:
                    try:
                        urllib.request.urlopen(origin + "/v1/me", timeout=5).close()
                    except urllib.error.HTTPError as error:
                        if error.code == 401 and error.url == origin + "/v1/me":
                            return True
        except (OSError, ValueError, KeyError, subprocess.SubprocessError):
            pass
        time.sleep(3)
    return False


def deploy(sha, fingerprint, binary):
    require(re.fullmatch("[a-f0-9]{40}", sha), "Invalid commit")
    old = re.fullmatch("VERSION=([0-9a-f]{8,40})", ENV.read_text().strip())
    require(old, "Unexpected Compose environment")
    previous = old[1]
    require((RELEASES / previous / "goofs-server").is_file(), "Missing recovery binary")
    current = RELEASES / previous / "inputs"
    origin = (PRIVATE / "api-origin").read_text().strip()
    require(re.fullmatch(r"https://[a-z0-9.-]+", origin), "Invalid API origin")
    pending = PRIVATE / "pending-rollout"
    require(not pending.exists(), "Interrupted rollout needs review")
    before = history()
    v4 = b"1,2,3,4"
    approved = b"1,2,3,4,5"
    require(before in (b"legacy", v4, approved), "Unexpected migration history")
    require(healthy(previous, before, origin), "Existing API failed preflight")
    if current.exists() and current.read_text() == fingerprint:
        require(before == approved, "Deployed migration history missing")
        print("Server inputs unchanged; skipped.")
        return
    for attempt in range(41):
        if idle():
            break
        if attempt == 40:
            raise Refused("Inference still active; retry deployment when quiet")
        time.sleep(15)
    if github("git/ref/heads/master")["object"]["sha"] != sha:
        print("Superseded by newer master; skipped.")
        return
    directory = backup()
    require(github("git/ref/heads/master")["object"]["sha"] == sha, "Superseded during backup")
    require(history() == before and idle(), "Activity or schema changed during backup; retry")
    release = RELEASES / sha
    if not release.exists():
        staged = Path(tempfile.mkdtemp(dir=RELEASES))
        (staged / "inputs").write_text(fingerprint)
        path = staged / "goofs-server"
        path.write_bytes(binary)
        path.chmod(0o755)
        staged.rename(release)
    require((release / "goofs-server").read_bytes() == binary, "Release collision")
    pending.write_text(str(directory))
    try:
        activate(sha)
        require(healthy(sha, approved, origin), "New API verification failed")
    except Exception:
        if before == v4:
            # Stop the candidate before checking whether its startup transaction committed.
            run("stop", "--timeout", "120", "api", stdout=subprocess.DEVNULL)
            # The previous binary rejects version 5 but ignores the nullable rating column.
            db("""
                BEGIN;
                SELECT pg_advisory_xact_lock(1735356262, 1);
                LOCK goofs_schema_migrations IN EXCLUSIVE MODE;
                DELETE FROM goofs_schema_migrations WHERE version = 5
                  AND (SELECT array_agg(version ORDER BY version) FROM goofs_schema_migrations)
                      = ARRAY[1,2,3,4,5];
                COMMIT;
            """)
        rollback_schema = history()
        require(rollback_schema == before or (before == b"legacy" and rollback_schema == approved),
                "Schema changed unexpectedly; manual recovery required")
        activate(previous)
        require(healthy(previous, rollback_schema, origin), "Rollback failed; manual recovery required")
        pending.unlink()
        raise Refused("Deployment failed; previous API restored and verified")
    pending.unlink()
    print(f"Deployed {sha}; binary, PostgreSQL, HTTPS health and authentication verified.")


def main():
    os.umask(0o077)
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    with (PRIVATE / "deploy.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        signal.alarm(90)
        release = receive(os.environ.get("SSH_ORIGINAL_COMMAND", ""), sys.stdin.buffer)
        signal.alarm(0)
        deploy(*release)


if __name__ == "__main__":
    try:
        main()
    except Refused as error:
        sys.exit(str(error))
    except Exception:
        sys.exit("Deployment stopped; inspect host, pending rollout and backup before retrying")
