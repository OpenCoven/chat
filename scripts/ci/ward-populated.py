"""Exercise two actual CLI releases with a populated disposable profile."""

import hashlib
import sqlite3
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier


def qualify(old, new, home):
    profile = home / ".coven"
    store = profile / "coven.sqlite3"
    env = {"HOME": str(home), "COVEN_HOME": str(profile), "PATH": "/usr/bin:/bin"}

    def run(binary, *args):
        return subprocess.run(
            [binary, *args],
            env=env,
            cwd=home,
            timeout=60,
            check=True,
            stdout=subprocess.PIPE,
            text=True,
        ).stdout

    run(old, "status")
    run(old, "familiars", "create", "Astra", "--id", "astra", "--json")
    workspace = profile / "workspaces/familiars/astra"
    (workspace / "MEMORY.md").write_text("Disposable migration memory.\n")
    (workspace / "example.txt").write_text("Disposable attachment.\n")
    # Synthetic durable rows exercise byte preservation, not runtime admission.
    now = "2026-01-01T00:00:00Z"
    rows = {
        "sessions": {
            "id": "s",
            "project_root": str(workspace),
            "harness": "coven-code",
            "title": "Fixture",
            "status": "completed",
            "created_at": now,
            "updated_at": now,
            "conversation_id": "resume-me",
            "familiar_id": "astra",
        },
        "events": {
            "id": "e",
            "session_id": "s",
            "kind": "message",
            "payload_json": '{"text":"Hello","attachment":"example.txt"}',
            "created_at": now,
        },
        "ward_audit": {
            "event_type": "validation_verdict",
            "familiar_id": "astra",
            "ward_hash": bytes(range(32)),
            "decision": "recorded",
            "files_touched": "[]",
            "submitted_at": now,
            "decided_at": now,
        },
        "scheduler_decisions": {
            "id": "d",
            "job_id": "j",
            "target_role": "worker",
            "target_json": "{}",
            "reason": "fixture",
            "inputs_json": "{}",
            "created_at": now,
        },
        "automation_definitions": {
            "id": "a",
            "name": "Fixture",
            "status": "draft",
            "definition_json": "{}",
            "created_at": now,
            "updated_at": now,
        },
        "automation_missions": {
            "mission_id": "m",
            "automation_id": "a",
            "occurrence_id": "o",
            "adoption_key": "k",
            "request_digest": "0" * 64,
            "authority": "owner_local",
            "principal_id": "p",
            "familiar_root_id": "astra",
            "familiar_revision_id": "r",
            "envelope_id": "f",
            "envelope_descriptor_digest": "1" * 64,
            "project_cwd": str(workspace),
            "statement": "Fixture",
            "timeout_minutes": 1,
            "submitted_at": now,
            "valid_until": "2026-01-01T00:01:00Z",
        },
    }
    with sqlite3.connect(store) as db:
        db.execute("PRAGMA foreign_keys=ON")
        for table, fields in rows.items():
            db.execute(
                f"INSERT INTO {table} ({','.join(fields)}) VALUES ({','.join('?' for _ in fields)})",
                tuple(fields.values()),
            )
    db.close()

    def snapshot(*, upgraded):
        files = [profile / "familiars.toml", *workspace.rglob("*")]
        data = {
            p: hashlib.sha256(p.read_bytes()).digest() for p in files if p.is_file()
        }
        with sqlite3.connect(store.as_uri() + "?mode=ro", uri=True) as connection:
            assert connection.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
            assert not connection.execute("PRAGMA foreign_key_check").fetchall()
            trigger = connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?",
                ("ward_audit_require_owner_attested_close_insert",),
            ).fetchone()
            assert bool(trigger) == upgraded, "Unexpected audit schema after startup"
            for table in rows:
                data[table] = connection.execute(
                    f"SELECT * FROM {table} ORDER BY rowid"
                ).fetchall()
                assert data[table]
        connection.close()
        return data

    before = snapshot(upgraded=False)
    barrier = Barrier(4)

    def start(_):
        barrier.wait(timeout=30)
        run(new, "status")

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(start, range(4)))
    run(new, "status")
    assert "Astra" in run(new, "familiars", "--json")
    after = snapshot(upgraded=True)
    assert after == before, [str(k) for k in before if after.get(k) != before[k]]
    rejected = subprocess.run(
        [old, "status"],
        check=False,
        env=env,
        cwd=home,
        timeout=60,
        capture_output=True,
        text=True,
    )
    assert rejected.returncode == 1
    assert "unsupported ward_audit schema fingerprint" in rejected.stderr
    assert snapshot(upgraded=True) == before
    run(new, "status")
    assert snapshot(upgraded=True) == before
    print("Concurrent upgrade preserved roster, workspace and rows in", *rows)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ward-populated-") as tmp:
        qualify(
            Path(sys.argv[1]).resolve(strict=True),
            Path(sys.argv[2]).resolve(strict=True),
            Path(tmp).resolve(),
        )
