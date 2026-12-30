# Provides SQL-backed CRUD and paginated filtered queries for maintenance/complaint tickets.
# Supports FOR UPDATE status updates inside transactions and IST timestamps.
from datetime import datetime, timedelta, timezone

try:
    from db import get_db_cursor
except ImportError:
    from backend.db import get_db_cursor

_IST = timezone(timedelta(hours=5, minutes=30))

SUPPORTED_TICKET_CATEGORIES = ("Wi-Fi", "Water", "Electricity", "Cleaning", "Other")
SUPPORTED_TICKET_STATUSES = ("OPEN", "IN_PROGRESS", "RESOLVED")

_TICKET_SELECT = """
    SELECT
        t.id,
        t.boarder_id,
        b.name AS boarder_name,
        b.phone AS boarder_phone,
        t.room_id,
        r.room_no,
        r.floor,
        t.category,
        t.title,
        t.description,
        t.status,
        t.admin_note,
        t.created_at,
        t.updated_at
    FROM tickets t
    JOIN boarders b ON t.boarder_id = b.id
    JOIN rooms r ON t.room_id = r.id
"""


def _now_ist_naive() -> datetime:
    """Return current India Standard Time wall-clock datetime."""
    return datetime.now(_IST).replace(tzinfo=None)


def create_ticket(
    boarder_id: int,
    room_id: int,
    category: str,
    title: str,
    description: str,
) -> dict:
    """Create a new OPEN maintenance ticket and return the created record."""
    if category not in SUPPORTED_TICKET_CATEGORIES:
        raise ValueError(f"Unsupported ticket category '{category}'.")
    now = _now_ist_naive()
    query = """
        INSERT INTO tickets (
            boarder_id, room_id, category, title, description, status, created_at, updated_at
        )
        VALUES (%s, %s, %s, %s, %s, 'OPEN', %s, %s)
    """
    with get_db_cursor(commit=True) as cursor:
        cursor.execute(query, (boarder_id, room_id, category, title, description, now, now))
        ticket_id = cursor.lastrowid
    return get_ticket_by_id(ticket_id)


def get_ticket_by_id(ticket_id: int, cursor=None, for_update: bool = False) -> dict | None:
    """Return a single ticket by ID, optionally locked FOR UPDATE."""
    lock_clause = " FOR UPDATE" if for_update else ""
    query = f"{_TICKET_SELECT} WHERE t.id = %s{lock_clause}"
    if cursor is not None:
        cursor.execute(query, (ticket_id,))
        return cursor.fetchone()
    with get_db_cursor() as own_cursor:
        own_cursor.execute(query, (ticket_id,))
        return own_cursor.fetchone()


def update_ticket_status(
    ticket_id: int,
    status: str,
    admin_note: str | None = None,
    cursor=None,
) -> dict | None:
    """Update ticket status and admin_note and return the updated ticket row."""
    norm_status = str(status or "").strip().upper()
    if norm_status not in SUPPORTED_TICKET_STATUSES:
        raise ValueError(f"Unsupported ticket status '{norm_status}'.")
    now = _now_ist_naive()
    query = """
        UPDATE tickets
        SET status = %s,
            admin_note = %s,
            updated_at = %s
        WHERE id = %s
    """
    params = (norm_status, admin_note, now, ticket_id)
    if cursor is not None:
        cursor.execute(query, params)
        return get_ticket_by_id(ticket_id, cursor=cursor)
    with get_db_cursor(commit=True) as own_cursor:
        own_cursor.execute(query, params)
    return get_ticket_by_id(ticket_id)


def query_tickets_paginated(
    boarder_id: int | None = None,
    status: str = "ALL",
    floor: str = "ALL",
    search: str = "",
    page: int = 1,
    limit: int = 20,
    cursor=None,
) -> tuple[list[dict], int]:
    """Return paginated tickets matching filters along with total matching count."""
    where_parts: list[str] = []
    params: list = []

    if boarder_id is not None:
        where_parts.append("t.boarder_id = %s")
        params.append(int(boarder_id))

    norm_status = str(status or "ALL").strip().upper()
    if norm_status in SUPPORTED_TICKET_STATUSES:
        where_parts.append("t.status = %s")
        params.append(norm_status)

    norm_floor = str(floor or "ALL").strip()
    if norm_floor and norm_floor != "ALL":
        where_parts.append("r.floor = %s")
        params.append(norm_floor)

    norm_search = str(search or "").strip()
    if norm_search:
        like_term = f"%{norm_search}%"
        where_parts.append(
            "(t.title LIKE %s OR t.description LIKE %s OR b.name LIKE %s OR r.room_no LIKE %s)"
        )
        params.extend([like_term, like_term, like_term, like_term])

    where_sql = f"WHERE {' AND '.join(where_parts)}" if where_parts else ""
    offset = max(0, (max(1, int(page)) - 1) * max(1, int(limit)))

    count_query = f"""
        SELECT COUNT(*) AS total
        FROM tickets t
        JOIN boarders b ON t.boarder_id = b.id
        JOIN rooms r ON t.room_id = r.id
        {where_sql}
    """
    data_query = f"""
        {_TICKET_SELECT}
        {where_sql}
        ORDER BY FIELD(t.status, 'OPEN', 'IN_PROGRESS', 'RESOLVED'), t.id DESC
        LIMIT %s OFFSET %s
    """

    if cursor is not None:
        cursor.execute(count_query, tuple(params))
        total = int((cursor.fetchone() or {}).get("total") or 0)
        cursor.execute(data_query, tuple(params) + (int(limit), int(offset)))
        rows = cursor.fetchall()
        return rows, total

    with get_db_cursor() as own_cursor:
        own_cursor.execute(count_query, tuple(params))
        total = int((own_cursor.fetchone() or {}).get("total") or 0)

        own_cursor.execute(data_query, tuple(params) + (int(limit), int(offset)))
        rows = own_cursor.fetchall()

    return rows, total
