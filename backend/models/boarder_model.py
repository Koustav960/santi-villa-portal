# Provides SQL-backed CRUD, room-based lookup, and soft-deactivation for boarders.
# Isolates all boarders table queries including guardian, joining date, and deposit fields.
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
        b.security_deposit,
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
    "security_deposit",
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
    security_deposit: float = 0.0,
) -> dict:
    """Insert a new boarder and return the created boarder record."""
    query = """
        INSERT INTO boarders (
            name, phone, room_id, food_opt_in, pin_code,
            guardian_phone, joining_date, security_deposit, is_active
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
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
                joining_date,
                security_deposit,
                is_active,
            ),
        )
        boarder_id = cursor.lastrowid
    return get_boarder_by_id(boarder_id)


def get_all_boarders(include_inactive: bool = False) -> list[dict]:
    """Return boarders joined with room info, optionally including inactive boarders."""
    where_clause = "" if include_inactive else "WHERE b.is_active = TRUE"
    query = f"""
        {_BOARDER_SELECT}
        {where_clause}
        ORDER BY CAST(r.room_no AS UNSIGNED), r.room_no, b.name
    """
    with get_db_cursor() as cursor:
        cursor.execute(query)
        return cursor.fetchall()


def get_boarder_by_id(boarder_id: int) -> dict | None:
    """Return a single boarder record by ID, or None if not found."""
    query = f"{_BOARDER_SELECT} WHERE b.id = %s"
    with get_db_cursor() as cursor:
        cursor.execute(query, (boarder_id,))
        return cursor.fetchone()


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


def update_boarder(boarder_id: int, **fields) -> dict | None:
    """Update allowed boarder fields and return the updated record, or None if missing."""
    updates = []
    params = []

    for field in _UPDATABLE_FIELDS:
        if field in fields:
            if field in ("guardian_phone", "joining_date") and fields[field] == "":
                updates.append(f"{field} = NULL")
            elif fields[field] is not None:
                updates.append(f"{field} = %s")
                params.append(fields[field])

    if not updates:
        return get_boarder_by_id(boarder_id)

    params.append(boarder_id)
    query = f"UPDATE boarders SET {', '.join(updates)} WHERE id = %s"
    with get_db_cursor(commit=True) as cursor:
        cursor.execute(query, tuple(params))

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
