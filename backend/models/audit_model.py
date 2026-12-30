# Provides SQL-backed write and paginated query helpers for the audit_logs table.
# Joins active transactions so financial audit trails commit atomically with mutations.
from datetime import datetime, timedelta, timezone
import json

try:
    from db import get_db_cursor
except ImportError:
    from backend.db import get_db_cursor

_IST = timezone(timedelta(hours=5, minutes=30))

SUPPORTED_AUDIT_ACTIONS = (
    "BILL_GENERATED",
    "CASH_PAID",
    "MARKED_PAID",
    "UPI_UTR_SUBMITTED",
    "UPI_APPROVED",
    "UPI_REJECTED",
    "PAYMENT_UNDONE",
    "RENT_UPDATED",
    "BOARDER_MOVEOUT",
    "DEPOSIT_UPDATED",
    "TICKET_UPDATED",
)


def _now_ist_naive() -> datetime:
    """Return current India Standard Time wall-clock datetime for DATETIME storage."""
    return datetime.now(_IST).replace(tzinfo=None)


def _serialize_payload(value) -> str | None:
    """Convert structured audit diff payloads cleanly into JSON strings."""
    if value is None:
        return None
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False, default=str)


def log_audit_event(
    actor_role: str,
    actor_id: str,
    action: str,
    target_table: str,
    target_id,
    old_value=None,
    new_value=None,
    cursor=None,
) -> None:
    """Insert an audit_logs entry using an existing transaction cursor or a fresh commit."""
    normalized_role = str(actor_role or "SYSTEM").upper()
    if normalized_role not in ("ADMIN", "STUDENT", "SYSTEM"):
        normalized_role = "SYSTEM"

    normalized_action = str(action or "").upper()
    if normalized_action not in SUPPORTED_AUDIT_ACTIONS:
        raise ValueError(f"Unsupported audit action '{normalized_action}'.")

    query = """
        INSERT INTO audit_logs (
            actor_role,
            actor_id,
            action,
            target_table,
            target_id,
            old_value,
            new_value,
            created_at
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
    """
    params = (
        normalized_role,
        str(actor_id or "system")[:100],
        normalized_action,
        str(target_table)[:50],
        str(target_id)[:50],
        _serialize_payload(old_value),
        _serialize_payload(new_value),
        _now_ist_naive(),
    )

    if cursor is not None:
        cursor.execute(query, params)
        return

    with get_db_cursor(commit=True) as own_cursor:
        own_cursor.execute(query, params)


def query_audit_logs(
    action: str = "ALL",
    month: str = "",
    start_date: str = "",
    end_date: str = "",
    search: str = "",
    page: int = 1,
    limit: int = 20,
) -> tuple[list[dict], int]:
    """Return paginated audit_logs rows and total matching row count."""
    where_parts: list[str] = []
    params: list = []

    norm_action = str(action or "ALL").strip().upper()
    if norm_action and norm_action != "ALL":
        where_parts.append("action = %s")
        params.append(norm_action)

    norm_month = str(month or "").strip()
    if norm_month:
        where_parts.append("DATE_FORMAT(created_at, '%Y-%m') = %s")
        params.append(norm_month)

    if start_date:
        where_parts.append("DATE(created_at) >= %s")
        params.append(start_date)
    if end_date:
        where_parts.append("DATE(created_at) <= %s")
        params.append(end_date)

    norm_search = str(search or "").strip()
    if norm_search:
        like_term = f"%{norm_search}%"
        where_parts.append(
            "(actor_id LIKE %s OR target_table LIKE %s OR target_id LIKE %s "
            "OR old_value LIKE %s OR new_value LIKE %s)"
        )
        params.extend([like_term, like_term, like_term, like_term, like_term])

    where_sql = f"WHERE {' AND '.join(where_parts)}" if where_parts else ""
    offset = max(0, (max(1, int(page)) - 1) * max(1, int(limit)))

    count_query = f"SELECT COUNT(*) AS total FROM audit_logs {where_sql}"
    data_query = f"""
        SELECT
            id,
            actor_role,
            actor_id,
            action,
            target_table,
            target_id,
            old_value,
            new_value,
            created_at
        FROM audit_logs
        {where_sql}
        ORDER BY id DESC
        LIMIT %s OFFSET %s
    """

    with get_db_cursor() as cursor:
        cursor.execute(count_query, tuple(params))
        count_row = cursor.fetchone() or {"total": 0}
        total = int(count_row["total"] or 0)

        cursor.execute(data_query, tuple(params) + (int(limit), int(offset)))
        rows = cursor.fetchall()

    return rows, total
