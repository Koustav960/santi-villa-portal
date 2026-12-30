# Automated local compressed MySQL/TiDB backup script using backend certifi TLS connection.
# Writes timestamped .json.gz dumps to backups/ with automatic 14-day rotation (no paid storage).
from datetime import datetime, timedelta, timezone
import gzip
import json
import os
from pathlib import Path
import sys
import time

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT / "backend"))

from db import get_db_cursor  # noqa: E402

_IST = timezone(timedelta(hours=5, minutes=30))
TABLES_TO_BACKUP = (
    "rooms",
    "boarders",
    "monthly_bills",
    "payments",
    "expenses",
    "audit_logs",
    "tickets",
)
RETENTION_DAYS = int(os.getenv("BACKUP_RETENTION_DAYS", "14"))


def dump_tables_json_gz(output_path: Path) -> dict[str, int]:
    """Export all PG billing tables into a gzipped JSON archive and return row counts."""
    snapshot = {
        "generated_at_ist": datetime.now(_IST).isoformat(),
        "tables": {},
    }
    counts: dict[str, int] = {}

    with get_db_cursor(dictionary=True) as cursor:
        for table in TABLES_TO_BACKUP:
            cursor.execute(f"SELECT * FROM {table}")
            rows = cursor.fetchall()
            snapshot["tables"][table] = rows
            counts[table] = len(rows)

    raw_bytes = json.dumps(snapshot, ensure_ascii=False, indent=2, default=str).encode("utf-8")
    with gzip.open(output_path, "wb", compresslevel=9) as gz_file:
        gz_file.write(raw_bytes)

    return counts


def rotate_old_backups(backup_dir: Path, retention_days: int = RETENTION_DAYS) -> list[str]:
    """Delete local backup .json.gz files older than retention_days and return removed names."""
    cutoff_ts = time.time() - (max(1, int(retention_days)) * 86400)
    removed: list[str] = []
    for path in backup_dir.glob("santi-villa-backup-*.json.gz"):
        try:
            if path.stat().st_mtime < cutoff_ts:
                path.unlink()
                removed.append(path.name)
        except OSError:
            pass
    return removed


def main() -> int:
    """Run local compressed backup and apply 14-day rotation."""
    stamp = datetime.now(_IST).strftime("%Y%m%d-%H%M%S")
    backup_dir = Path(os.getenv("BACKUP_DIR", str(PROJECT_ROOT / "backups")))
    backup_dir.mkdir(parents=True, exist_ok=True)
    archive_path = backup_dir / f"santi-villa-backup-{stamp}.json.gz"

    counts = dump_tables_json_gz(archive_path)
    removed = rotate_old_backups(backup_dir, retention_days=RETENTION_DAYS)
    summary = ", ".join(f"{tbl}:{cnt}" for tbl, cnt in counts.items())
    print(f"Backup created: {archive_path} ({summary})")
    if removed:
        print(f"Rotated {len(removed)} backup(s) older than {RETENTION_DAYS} days.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
