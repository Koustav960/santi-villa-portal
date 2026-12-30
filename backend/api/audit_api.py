# Provides Admin-only REST endpoint to inspect paginated financial & operational audit logs.
# Supports filtering by action, month (YYYY-MM), and free-text search across snapshots.
import json
import math
from flask import Blueprint, jsonify, request

try:
    from models import audit_model
    from security import require_admin
except ImportError:
    from backend.models import audit_model
    from backend.security import require_admin

audit_bp = Blueprint("audit", __name__, url_prefix="/api/audit-logs")


def _parse_json_safe(raw: str | None):
    """Parse JSON diff string if valid, otherwise return raw string."""
    if not raw:
        return None
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return raw


def _serialize_audit_row(row: dict) -> dict:
    """Convert an audit_logs DB row into a JSON-safe response dict."""
    created_at = row.get("created_at")
    return {
        "id": int(row["id"]),
        "actor_role": row["actor_role"],
        "actor_id": row["actor_id"],
        "action": row["action"],
        "target_table": row["target_table"],
        "target_id": int(row["target_id"]),
        "old_value": _parse_json_safe(row.get("old_value")),
        "new_value": _parse_json_safe(row.get("new_value")),
        "created_at": created_at.isoformat() if hasattr(created_at, "isoformat") else created_at,
    }


@audit_bp.get("")
@require_admin
def list_audit_logs():
    """Return paginated audit trail records with action, month, and search filters."""
    try:
        page = max(1, int(request.args.get("page", 1)))
    except (TypeError, ValueError):
        page = 1

    try:
        limit = max(1, min(100, int(request.args.get("limit", 20))))
    except (TypeError, ValueError):
        limit = 20

    action = str(request.args.get("action") or "ALL").strip()
    month = str(request.args.get("month") or "").strip()
    start_date = str(request.args.get("start_date") or "").strip()
    end_date = str(request.args.get("end_date") or "").strip()
    search = str(request.args.get("search") or "").strip()

    rows, total = audit_model.query_audit_logs(
        action=action,
        month=month,
        start_date=start_date,
        end_date=end_date,
        search=search,
        page=page,
        limit=limit,
    )
    total_pages = max(1, math.ceil(total / limit)) if total > 0 else 1

    return (
        jsonify(
            {
                "items": [_serialize_audit_row(r) for r in rows],
                "total": total,
                "page": page,
                "limit": limit,
                "total_pages": total_pages,
            }
        ),
        200,
    )
