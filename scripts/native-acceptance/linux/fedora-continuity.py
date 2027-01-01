"""Verify a closed disposable Fedora profile after two real desktop launches."""

import json
import sqlite3
import sys
from pathlib import Path


def check(home: Path, familiar: str, expected: int) -> dict:
    profile = home.resolve(strict=True) / ".coven"
    db = (profile / "coven.sqlite3").resolve(strict=True)
    # Only run after Chat and the test CLI have exited. Ignore no WAL frames.
    if Path(f"{db}-wal").exists() and Path(f"{db}-wal").stat().st_size:
        raise RuntimeError("Wait for the disposable profile to finish checkpointing")
    connection = sqlite3.connect(db.as_uri() + "?mode=ro&immutable=1", uri=True)
    try:
        connection.execute("PRAGMA trusted_schema=OFF")
        if connection.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise RuntimeError("Integrity check failed")
        if connection.execute("PRAGMA foreign_key_check").fetchone():
            raise RuntimeError("Broken references")
        if not connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?",
            ("ward_audit_require_owner_attested_close_insert",),
        ).fetchone():
            raise RuntimeError("Expected the 0.5.3 audit boundary trigger")
        rows = connection.execute(
            "SELECT status, exit_code, conversation_id FROM sessions WHERE familiar_id=?",
            (familiar,),
        ).fetchall()
        if len(rows) != expected or any(
            status != "completed" or code != 0 or not conversation
            for status, code, conversation in rows
        ):
            raise RuntimeError("Expected exactly the requested successful turns")
        if len({row[2] for row in rows}) != 1:
            raise RuntimeError("The second launch did not resume the conversation")
        return {"completed": len(rows), "conversations": 1, "integrity": "ok"}
    finally:
        connection.close()


if __name__ == "__main__":
    if len(sys.argv) != 4 or sys.argv[3] not in {"1", "2", "3"}:
        raise SystemExit(
            "Usage: fedora-continuity.py DISPOSABLE_HOME FAMILIAR_ID 1|2|3"
        )
    print(json.dumps(check(Path(sys.argv[1]), sys.argv[2], int(sys.argv[3]))))
