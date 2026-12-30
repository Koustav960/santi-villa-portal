# Provides SQL-backed CRUD, move-out settlement updates, and FOR UPDATE lookups for boarders.
# Preserves full billing history on move-out while supporting deposit & lifecycle fields.
try:
    from db import get_db_cursor
except ImportError:
    from backend.db import get_db_cursor

_BOARDER_SELECT = """
    SELECT
        b.id,
        b.name,
        b.phone,
        b.room_id,
        r.room_no,
        r.floor,
        r.max_beds,
        b.food_opt_in,
        b.pin_code,
        b.guardian_phone,
        b.joining_date,
        b.join_date,
        b.moveout_date,
        b.moveout_status,
        b.security_deposit,
        b.deposit_refunded,
        b.deposit_note,
        b.is_active,
        b.created_at
    FROM boarders b
    JOIN rooms r ON b.room_id = r.id
"""

_UPDATABLE_FIELDS = (
    "name",
    "phone",
    "room_id",
    "food_opt_in",
    "pin_code",
    "guardian_phone",
    "joining_date",
    "join_date",
    "moveout_date",
    "moveout_status",
    "security_deposit",
    "deposit_refunded",
    "deposit_note",
    "is_active",
)


def create_boarder(
    name: str,
    phone: str,
    room_id: int,
    pin_code: str,
    food_opt_in: bool = True,
    is_active: bool = True,
    guardian_phone: str | None = None,
    joining_date: str | None = None,
    join_date: str | None = None,
    security_deposit: float = 0.0,
) -> dict:
    """Insert a new boarder and return the created boarder record."""
    resolved_join = join_date or joining_date
    query = """
        INSERT INTO boarders (
            name, phone, room_id, food_opt_in, pin_code,
            guardian_phone, joining_date, join_date, moveout_status,
            security_deposit, deposit_refunded, is_active
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'ACTIVE', %s, 0.00, %s)
    """
    with get_db_cursor(commit=True) as cursor:
        cursor.execute(
            query,
            (
                name,
                phone,
                room_id,
                food_opt_in,
                pin_code,
                guardian_phone,
                resolved_join,
                resolved_join,
                security_deposit,
                is_active,
            ),
        )
        boarder_id = cursor.lastrowid
    return get_boarder_by_id(boarder_id)


def get_all_boarders(include_inactive: bool = False, cursor=None) -> list[dict]:
    """Return boarders joined with room info, optionally including inactive/moved-out boarders."""
    where_clause = "" if include_inactive else "WHERE b.is_active = TRUE"
    query = f"""
        {_BOARDER_SELECT}
        {where_clause}
        ORDER BY b.is_active DESC, CAST(r.room_no AS UNSIGNED), r.room_no, b.name
    """
    if cursor is not None:
        cursor.execute(query)
        return cursor.fetchall()
    with get_db_cursor() as own_cursor:
        own_cursor.execute(query)
        return own_cursor.fetchall()


def get_boarder_by_id(boarder_id: int, cursor=None, for_update: bool = False) -> dict | None:
    """Return a single boarder record by ID, optionally locked FOR UPDATE."""
    lock_clause = " FOR UPDATE" if for_update else ""
    query = f"{_BOARDER_SELECT} WHERE b.id = %s{lock_clause}"
    if cursor is not None:
        cursor.execute(query, (boarder_id,))
        return cursor.fetchone()
    with get_db_cursor() as own_cursor:
        own_cursor.execute(query, (boarder_id,))
        return own_cursor.fetchone()


def get_boarder_by_phone(phone: str) -> dict | None:
    """Return a single boarder record by unique phone number, or None if not found."""
    query = f"{_BOARDER_SELECT} WHERE b.phone = %s"
    with get_db_cursor() as cursor:
        cursor.execute(query, (phone,))
        return cursor.fetchone()


def get_active_boarders_by_room(room_id: int) -> list[dict]:
    """Return all active boarders currently assigned to the specified room_id."""
    query = f"""
        {_BOARDER_SELECT}
        WHERE b.room_id = %s AND b.is_active = TRUE
        ORDER BY b.name
    """
    with get_db_cursor() as cursor:
        cursor.execute(query, (room_id,))
        return cursor.fetchall()


def update_boarder(boarder_id: int, cursor=None, **fields) -> dict | None:
    """Update allowed boarder fields and return the updated record, or None if missing."""
    updates = []
    params = []

    for field in _UPDATABLE_FIELDS:
        if field in fields:
            if field in ("guardian_phone", "joining_date", "join_date", "moveout_date", "deposit_note") and fields[field] == "":
                updates.append(f"{field} = NULL")
            elif fields[field] is not None:
                updates.append(f"{field} = %s")
                params.append(fields[field])

    if not updates:
        return get_boarder_by_id(boarder_id, cursor=cursor)

    params.append(boarder_id)
    query = f"UPDATE boarders SET {', '.join(updates)} WHERE id = %s"
    if cursor is not None:
        cursor.execute(query, tuple(params))
        return get_boarder_by_id(boarder_id, cursor=cursor)

    with get_db_cursor(commit=True) as own_cursor:
        own_cursor.execute(query, tuple(params))
    return get_boarder_by_id(boarder_id)


def execute_boarder_moveout(
    boarder_id: int,
    moveout_date: str,
    deposit_refunded: float,
    deposit_note: str | None = None,
    cursor=None,
) -> dict | None:
    """Mark boarder MOVED_OUT and inactive without deleting historical bills."""
    query = """
        UPDATE boarders
        SET is_active = FALSE,
            moveout_status = 'MOVED_OUT',
            moveout_date = %s,
            deposit_refunded = %s,
            deposit_note = %s
        WHERE id = %s
    """
    params = (moveout_date, deposit_refunded, deposit_note, boarder_id)
    if cursor is not None:
        cursor.execute(query, params)
        return get_boarder_by_id(boarder_id, cursor=cursor)

    with get_db_cursor(commit=True) as own_cursor:
        own_cursor.execute(query, params)
    return get_boarder_by_id(boarder_id)


def deactivate_boarder(boarder_id: int) -> dict | None:
    """Soft-deactivate a boarder by setting is_active to FALSE and return the record."""
    query = "UPDATE boarders SET is_active = FALSE WHERE id = %s"
    with get_db_cursor(commit=True) as cursor:
        cursor.execute(query, (boarder_id,))
    return get_boarder_by_id(boarder_id)


def delete_boarder(boarder_id: int) -> bool:
    """Hard-delete a boarder by ID and return True if a row was removed."""
    query = "DELETE FROM boarders WHERE id = %s"
    with get_db_cursor(commit=True) as cursor:
        cursor.execute(query, (boarder_id,))
        return cursor.rowcount > 0
