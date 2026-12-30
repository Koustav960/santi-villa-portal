# Provides SQL-backed CRUD operations for the rooms table including floor and bed capacity.
# Encapsulates all room queries away from routes, business logic, and db connection code.
try:
    from db import get_db_cursor
except ImportError:
    from backend.db import get_db_cursor

_ROOM_SELECT = "SELECT id, room_no, floor, max_beds, base_rent FROM rooms"


def create_room(
    room_no: str,
    base_rent: float,
    floor: str = "Ground Floor",
    max_beds: int = 3,
) -> dict:
    """Insert a new room and return the created room record."""
    query = "INSERT INTO rooms (room_no, floor, max_beds, base_rent) VALUES (%s, %s, %s, %s)"
    with get_db_cursor(commit=True) as cursor:
        cursor.execute(query, (str(room_no), floor, max_beds, base_rent))
        room_id = cursor.lastrowid
    return get_room_by_id(room_id)


def get_all_rooms(cursor=None) -> list[dict]:
    """Return all rooms ordered numerically then lexicographically by room_no."""
    query = f"""
        {_ROOM_SELECT}
        ORDER BY CAST(room_no AS UNSIGNED), room_no
    """
    if cursor is not None:
        cursor.execute(query)
        return cursor.fetchall()
    with get_db_cursor() as own_cursor:
        own_cursor.execute(query)
        return own_cursor.fetchall()


def get_room_by_id(room_id: int) -> dict | None:
    """Return a single room by primary key ID, or None if not found."""
    query = f"{_ROOM_SELECT} WHERE id = %s"
    with get_db_cursor() as cursor:
        cursor.execute(query, (room_id,))
        return cursor.fetchone()


def get_room_by_no(room_no: str) -> dict | None:
    """Return a single room by its unique room_no, or None if not found."""
    query = f"{_ROOM_SELECT} WHERE room_no = %s"
    with get_db_cursor() as cursor:
        cursor.execute(query, (str(room_no),))
        return cursor.fetchone()


def update_room(
    room_id: int,
    room_no: str | None = None,
    base_rent: float | None = None,
    floor: str | None = None,
    max_beds: int | None = None,
) -> dict | None:
    """Update provided room fields and return the updated record, or None if missing."""
    updates = []
    params = []

    if room_no is not None:
        updates.append("room_no = %s")
        params.append(str(room_no))
    if floor is not None:
        updates.append("floor = %s")
        params.append(str(floor))
    if max_beds is not None:
        updates.append("max_beds = %s")
        params.append(int(max_beds))
    if base_rent is not None:
        updates.append("base_rent = %s")
        params.append(base_rent)

    if not updates:
        return get_room_by_id(room_id)

    params.append(room_id)
    query = f"UPDATE rooms SET {', '.join(updates)} WHERE id = %s"
    with get_db_cursor(commit=True) as cursor:
        cursor.execute(query, tuple(params))

    return get_room_by_id(room_id)


def delete_room(room_id: int) -> bool:
    """Delete a room by ID and return True if a row was removed."""
    query = "DELETE FROM rooms WHERE id = %s"
    with get_db_cursor(commit=True) as cursor:
        cursor.execute(query, (room_id,))
        return cursor.rowcount > 0
