# Provides SQL-backed CRUD and row-locked operations for the payments verification table.
# Tracks Cash and 12-digit UPI UTR submissions with active_utr uniqueness enforcement.
from datetime import datetime, timedelta, timezone

try:
    from db import get_db_cursor
except ImportError:
    from backend.db import get_db_cursor

_IST = timezone(timedelta(hours=5, minutes=30))

SUPPORTED_PAYMENT_APPS = ("PhonePe", "Paytm", "GPay", "super.money", "BHIM", "Other")
SUPPORTED_PAYMENT_METHODS = ("CASH", "UPI_UTR")
SUPPORTED_PAYMENT_STATUSES = ("PENDING_VERIFICATION", "SUCCESS", "REJECTED", "UNDONE")

_PAYMENT_SELECT = """
    SELECT
        p.id,
        p.bill_id,
        p.boarder_id,
        b.name AS boarder_name,
        b.phone AS boarder_phone,
        r.id AS room_id,
        r.room_no,
        r.floor,
        mb.billing_month,
        mb.status AS bill_status,
        p.method,
        p.amount,
        p.utr_number,
        p.active_utr,
        p.payment_app,
        p.paid_to_upi_id,
        p.status,
        p.student_note,
        p.admin_note,
        p.verified_by,
        p.verified_at,
        (p.proof_image IS NOT NULL AND p.proof_image <> '') AS has_proof,
        p.created_at
    FROM payments p
    JOIN monthly_bills mb ON p.bill_id = mb.id
    JOIN boarders b ON p.boarder_id = b.id
    JOIN rooms r ON b.room_id = r.id
"""


def _now_ist_naive() -> datetime:
    """Return current India Standard Time wall-clock datetime."""
    return datetime.now(_IST).replace(tzinfo=None)


def create_upi_utr_payment(
    bill_id: int,
    boarder_id: int,
    amount: float,
    utr_number: str,
    payment_app: str,
    paid_to_upi_id: str | None = None,
    student_note: str | None = None,
    proof_image: str | None = None,
    cursor=None,
) -> dict:
    """Insert a PENDING_VERIFICATION UPI_UTR payment record with active_utr uniqueness."""
    now = _now_ist_naive()
    query = """
        INSERT INTO payments (
            bill_id, boarder_id, method, amount, utr_number, active_utr,
            payment_app, paid_to_upi_id, status, student_note, proof_image, created_at
        )
        VALUES (%s, %s, 'UPI_UTR', %s, %s, %s, %s, %s, 'PENDING_VERIFICATION', %s, %s, %s)
    """
    params = (
        int(bill_id),
        int(boarder_id),
        amount,
        utr_number,
        utr_number,
        payment_app,
        paid_to_upi_id or None,
        student_note or None,
        proof_image or None,
        now,
    )
    if cursor is not None:
        cursor.execute(query, params)
        payment_id = cursor.lastrowid
        return get_payment_by_id(payment_id, cursor=cursor)

    with get_db_cursor(commit=True) as own_cursor:
        own_cursor.execute(query, params)
        payment_id = own_cursor.lastrowid
    return get_payment_by_id(payment_id)


def create_admin_direct_payment(
    bill_id: int,
    boarder_id: int,
    method: str,
    amount: float,
    utr_number: str | None = None,
    payment_app: str | None = None,
    paid_to_upi_id: str | None = None,
    verified_by: str = "admin",
    admin_note: str | None = None,
    cursor=None,
) -> dict:
    """Record an Admin-settled direct CASH or UPI_UTR payment as SUCCESS."""
    now = _now_ist_naive()
    norm_method = "UPI_UTR" if str(method).upper() == "UPI_UTR" else "CASH"
    active_utr = utr_number if norm_method == "UPI_UTR" and utr_number else None
    query = """
        INSERT INTO payments (
            bill_id, boarder_id, method, amount, utr_number, active_utr,
            payment_app, paid_to_upi_id, status, admin_note, verified_by, verified_at, created_at
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'SUCCESS', %s, %s, %s, %s)
    """
    params = (
        int(bill_id),
        int(boarder_id),
        norm_method,
        amount,
        utr_number or None,
        active_utr,
        payment_app or None,
        paid_to_upi_id or None,
        admin_note or None,
        verified_by,
        now,
        now,
    )
    if cursor is not None:
        cursor.execute(query, params)
        payment_id = cursor.lastrowid
        return get_payment_by_id(payment_id, cursor=cursor)

    with get_db_cursor(commit=True) as own_cursor:
        own_cursor.execute(query, params)
        payment_id = own_cursor.lastrowid
    return get_payment_by_id(payment_id)


def get_payment_by_id(payment_id: int, cursor=None, for_update: bool = False) -> dict | None:
    """Return a single payment row by ID, optionally locked FOR UPDATE."""
    lock_clause = " FOR UPDATE" if for_update else ""
    query = f"{_PAYMENT_SELECT} WHERE p.id = %s{lock_clause}"
    if cursor is not None:
        cursor.execute(query, (payment_id,))
        return cursor.fetchone()
    with get_db_cursor() as own_cursor:
        own_cursor.execute(query, (payment_id,))
        return own_cursor.fetchone()


def get_payment_proof_by_id(payment_id: int) -> dict | None:
    """Lazy-fetch compressed payment screenshot proof along with minimal verification metadata."""
    query = """
        SELECT
            p.id,
            p.boarder_id,
            b.name AS boarder_name,
            r.room_no,
            mb.billing_month,
            p.amount,
            p.utr_number,
            p.payment_app,
            p.paid_to_upi_id,
            p.status,
            p.proof_image,
            p.created_at
        FROM payments p
        JOIN monthly_bills mb ON p.bill_id = mb.id
        JOIN boarders b ON p.boarder_id = b.id
        JOIN rooms r ON b.room_id = r.id
        WHERE p.id = %s
    """
    with get_db_cursor() as own_cursor:
        own_cursor.execute(query, (int(payment_id),))
        return own_cursor.fetchone()


def get_latest_payment_for_bill(
    bill_id: int,
    status: str | None = None,
    cursor=None,
    for_update: bool = False,
) -> dict | None:
    """Return the most recent payment record for a bill (optionally filtered by status)."""
    lock_clause = " FOR UPDATE" if for_update else ""
    where = "p.bill_id = %s"
    params: list = [int(bill_id)]
    if status:
        where += " AND p.status = %s"
        params.append(status)
    query = f"{_PAYMENT_SELECT} WHERE {where} ORDER BY p.id DESC LIMIT 1{lock_clause}"
    if cursor is not None:
        cursor.execute(query, tuple(params))
        return cursor.fetchone()
    with get_db_cursor() as own_cursor:
        own_cursor.execute(query, tuple(params))
        return own_cursor.fetchone()


def get_latest_payments_map_for_bills(bill_ids: list[int], cursor=None) -> dict[int, dict]:
    """Return a mapping of bill_id -> latest payment record for Student/Admin UI badges."""
    if not bill_ids:
        return {}
    placeholders = ", ".join(["%s"] * len(bill_ids))
    query = f"""
        {_PAYMENT_SELECT}
        WHERE p.id IN (
            SELECT MAX(id) FROM payments WHERE bill_id IN ({placeholders}) GROUP BY bill_id
        )
    """
    if cursor is not None:
        cursor.execute(query, tuple(int(bid) for bid in bill_ids))
        rows = cursor.fetchall()
    else:
        with get_db_cursor() as own_cursor:
            own_cursor.execute(query, tuple(int(bid) for bid in bill_ids))
            rows = own_cursor.fetchall()
    return {int(row["bill_id"]): row for row in rows}


def query_pending_upi_payments(page: int = 1, limit: int = 20) -> tuple[list[dict], int]:
    """Return paginated PENDING_VERIFICATION UPI UTR submissions ordered oldest first."""
    offset = max(0, (max(1, int(page)) - 1) * max(1, int(limit)))
    count_query = "SELECT COUNT(*) AS total FROM payments WHERE status = 'PENDING_VERIFICATION'"
    data_query = f"""
        {_PAYMENT_SELECT}
        WHERE p.status = 'PENDING_VERIFICATION'
        ORDER BY p.created_at ASC, p.id ASC
        LIMIT %s OFFSET %s
    """
    with get_db_cursor() as cursor:
        cursor.execute(count_query)
        total = int((cursor.fetchone() or {}).get("total") or 0)
        cursor.execute(data_query, (int(limit), int(offset)))
        rows = cursor.fetchall()
    return rows, total


def approve_payment(
    payment_id: int,
    verified_by: str,
    admin_note: str | None = None,
    cursor=None,
) -> dict | None:
    """Mark a PENDING_VERIFICATION payment as SUCCESS."""
    now = _now_ist_naive()
    query = """
        UPDATE payments
        SET status = 'SUCCESS',
            verified_by = %s,
            verified_at = %s,
            admin_note = COALESCE(%s, admin_note)
        WHERE id = %s
    """
    params = (verified_by, now, admin_note, int(payment_id))
    if cursor is not None:
        cursor.execute(query, params)
        return get_payment_by_id(payment_id, cursor=cursor)
    with get_db_cursor(commit=True) as own_cursor:
        own_cursor.execute(query, params)
    return get_payment_by_id(payment_id)


def reject_payment(
    payment_id: int,
    verified_by: str,
    admin_note: str,
    cursor=None,
) -> dict | None:
    """Mark a PENDING_VERIFICATION payment as REJECTED and release active_utr for resubmission."""
    now = _now_ist_naive()
    query = """
        UPDATE payments
        SET status = 'REJECTED',
            active_utr = NULL,
            admin_note = %s,
            verified_by = %s,
            verified_at = %s
        WHERE id = %s
    """
    params = (admin_note[:255], verified_by, now, int(payment_id))
    if cursor is not None:
        cursor.execute(query, params)
        return get_payment_by_id(payment_id, cursor=cursor)
    with get_db_cursor(commit=True) as own_cursor:
        own_cursor.execute(query, params)
    return get_payment_by_id(payment_id)


def revert_payment_on_undo(
    payment_id: int,
    new_status: str,
    clear_active_utr: bool = False,
    cursor=None,
) -> dict | None:
    """Revert a SUCCESS payment either back to PENDING_VERIFICATION or UNDONE."""
    if new_status not in ("PENDING_VERIFICATION", "UNDONE"):
        raise ValueError(f"Unsupported undo status '{new_status}'.")
    active_utr_expr = "NULL" if clear_active_utr else "active_utr"
    query = f"""
        UPDATE payments
        SET status = %s,
            active_utr = {active_utr_expr},
            verified_by = NULL,
            verified_at = NULL
        WHERE id = %s
    """
    params = (new_status, int(payment_id))
    if cursor is not None:
        cursor.execute(query, params)
        return get_payment_by_id(payment_id, cursor=cursor)
    with get_db_cursor(commit=True) as own_cursor:
        own_cursor.execute(query, params)
    return get_payment_by_id(payment_id)
