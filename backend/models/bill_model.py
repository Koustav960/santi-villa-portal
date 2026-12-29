# Provides SQL-backed operations for inserting, updating, querying, and settling monthly bills.
# Supports carry-forward arrears (previous_due), extensible payment_mode, and UTR references.
from datetime import datetime

try:
    from config import Config
    from db import get_db_cursor
except ImportError:
    from backend.config import Config
    from backend.db import get_db_cursor

SUPPORTED_PAYMENT_MODES = ("CASH", "UPI")

_BILL_SELECT = """
    SELECT
        mb.id,
        mb.boarder_id,
        b.name AS boarder_name,
        b.phone AS boarder_phone,
        b.food_opt_in,
        b.is_active AS boarder_is_active,
        r.room_no,
        r.floor,
        mb.billing_month,
        mb.rent,
        mb.electricity_share,
        mb.water_share,
        mb.food_charge,
        mb.previous_due,
        mb.total_amount,
        mb.status,
        mb.payment_mode,
        mb.transaction_ref,
        mb.utr_submitted_at,
        mb.paid_at
    FROM monthly_bills mb
    JOIN boarders b ON mb.boarder_id = b.id
    JOIN rooms r ON b.room_id = r.id
"""


def _resolve_payment_mode(payment_mode: str | None) -> str:
    """Validate and return a normalized payment mode, defaulting to Config.DEFAULT_PAYMENT_MODE."""
    mode = (payment_mode or Config.DEFAULT_PAYMENT_MODE).upper()
    if mode not in SUPPORTED_PAYMENT_MODES:
        raise ValueError(f"Unsupported payment mode '{mode}'. Expected one of {SUPPORTED_PAYMENT_MODES}.")
    return mode


def get_unpaid_previous_due(boarder_id: int, billing_month: str) -> float:
    """Sum unpaid charges from earlier PENDING months (< billing_month) without double-counting."""
    query = """
        SELECT COALESCE(SUM(rent + electricity_share + water_share + food_charge), 0) AS due
        FROM monthly_bills
        WHERE boarder_id = %s
          AND billing_month < %s
          AND status = 'PENDING'
    """
    with get_db_cursor() as cursor:
        cursor.execute(query, (boarder_id, billing_month))
        row = cursor.fetchone()
    return float(row["due"] if row and row["due"] is not None else 0.0)


def upsert_monthly_bill(
    boarder_id: int,
    billing_month: str,
    rent: float,
    electricity_share: float,
    water_share: float,
    food_charge: float,
    total_amount: float,
    previous_due: float = 0.0,
    status: str = "PENDING",
    payment_mode: str | None = None,
) -> dict:
    """Insert a monthly bill or update charges on duplicate (boarder_id, billing_month)."""
    resolved_mode = _resolve_payment_mode(payment_mode)
    query = """
        INSERT INTO monthly_bills (
            boarder_id,
            billing_month,
            rent,
            electricity_share,
            water_share,
            food_charge,
            previous_due,
            total_amount,
            status,
            payment_mode
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
        ON DUPLICATE KEY UPDATE
            rent = IF(status = 'PAID', rent, VALUES(rent)),
            electricity_share = IF(status = 'PAID', electricity_share, VALUES(electricity_share)),
            water_share = IF(status = 'PAID', water_share, VALUES(water_share)),
            food_charge = IF(status = 'PAID', food_charge, VALUES(food_charge)),
            previous_due = IF(status = 'PAID', previous_due, VALUES(previous_due)),
            total_amount = IF(status = 'PAID', total_amount, VALUES(total_amount)),
            status = IF(status = 'PAID', 'PAID', VALUES(status)),
            payment_mode = IF(status = 'PAID', payment_mode, VALUES(payment_mode))
    """
    with get_db_cursor(commit=True) as cursor:
        cursor.execute(
            query,
            (
                boarder_id,
                billing_month,
                rent,
                electricity_share,
                water_share,
                food_charge,
                previous_due,
                total_amount,
                status,
                resolved_mode,
            ),
        )
    return get_bill_by_boarder_and_month(boarder_id, billing_month)


def get_bill_by_id(bill_id: int) -> dict | None:
    """Return a single monthly bill by ID, or None if not found."""
    query = f"{_BILL_SELECT} WHERE mb.id = %s"
    with get_db_cursor() as cursor:
        cursor.execute(query, (bill_id,))
        return cursor.fetchone()


def get_bill_by_boarder_and_month(boarder_id: int, billing_month: str) -> dict | None:
    """Return a single monthly bill for a boarder and billing_month (YYYY-MM), or None."""
    query = f"{_BILL_SELECT} WHERE mb.boarder_id = %s AND mb.billing_month = %s"
    with get_db_cursor() as cursor:
        cursor.execute(query, (boarder_id, billing_month))
        return cursor.fetchone()


def get_bills_by_month(billing_month: str) -> list[dict]:
    """Return active boarder bills (and any PAID historical bills) for a billing_month."""
    query = f"""
        {_BILL_SELECT}
        WHERE mb.billing_month = %s
          AND (b.is_active = TRUE OR mb.status = 'PAID')
        ORDER BY CAST(r.room_no AS UNSIGNED), r.room_no, b.name
    """
    with get_db_cursor() as cursor:
        cursor.execute(query, (billing_month,))
        return cursor.fetchall()


def delete_pending_bills_for_boarder(boarder_id: int) -> int:
    """Remove unpaid PENDING bills when a boarder is deactivated, preserving PAID history."""
    query = "DELETE FROM monthly_bills WHERE boarder_id = %s AND status = 'PENDING'"
    with get_db_cursor(commit=True) as cursor:
        cursor.execute(query, (boarder_id,))
        return cursor.rowcount


def get_undo_status(status: str, paid_at) -> tuple[bool, int]:
    """Return (can_undo, seconds_left) allowing Undo only within Config.PAYMENT_UNDO_WINDOW_MINUTES."""
    if str(status).upper() != "PAID" or paid_at is None:
        return False, 0

    if isinstance(paid_at, str):
        try:
            paid_dt = datetime.fromisoformat(paid_at)
        except ValueError:
            return False, 0
    else:
        paid_dt = paid_at

    if getattr(paid_dt, "tzinfo", None) is not None:
        paid_dt = paid_dt.replace(tzinfo=None)

    window_seconds = max(60, int(Config.PAYMENT_UNDO_WINDOW_MINUTES) * 60)
    elapsed = (datetime.now() - paid_dt).total_seconds()
    if -5 <= elapsed <= window_seconds:
        return True, max(0, int(window_seconds - max(0.0, elapsed)))
    return False, 0


def mark_bill_pending(bill_id: int) -> dict | None:
    """Revert a mistakenly settled bill back to PENDING status and clear paid timestamp."""
    query = """
        UPDATE monthly_bills
        SET status = 'PENDING',
            payment_mode = %s,
            paid_at = NULL
        WHERE id = %s
    """
    with get_db_cursor(commit=True) as cursor:
        cursor.execute(query, (Config.DEFAULT_PAYMENT_MODE, bill_id))
    return get_bill_by_id(bill_id)


def get_bills_by_boarder(boarder_id: int) -> list[dict]:
    """Return all monthly bills for a given boarder ordered from newest month to oldest."""
    query = f"""
        {_BILL_SELECT}
        WHERE mb.boarder_id = %s
        ORDER BY mb.billing_month DESC
    """
    with get_db_cursor() as cursor:
        cursor.execute(query, (boarder_id,))
        return cursor.fetchall()


def submit_bill_utr(bill_id: int, transaction_ref: str) -> dict | None:
    """Store a student-submitted UPI UTR reference pending admin confirmation."""
    query = """
        UPDATE monthly_bills
        SET payment_mode = 'UPI',
            transaction_ref = %s,
            utr_submitted_at = %s
        WHERE id = %s
    """
    with get_db_cursor(commit=True) as cursor:
        cursor.execute(query, (transaction_ref, datetime.now(), bill_id))
    return get_bill_by_id(bill_id)


def mark_bill_paid(
    bill_id: int,
    payment_mode: str | None = None,
    paid_at: datetime | None = None,
    transaction_ref: str | None = None,
) -> dict | None:
    """Mark a bill as PAID with the resolved payment_mode, optional UTR, and timestamp."""
    resolved_mode = _resolve_payment_mode(payment_mode)
    paid_timestamp = paid_at or datetime.now()
    query = """
        UPDATE monthly_bills
        SET status = 'PAID',
            payment_mode = %s,
            transaction_ref = COALESCE(%s, transaction_ref),
            paid_at = %s
        WHERE id = %s
    """
    with get_db_cursor(commit=True) as cursor:
        cursor.execute(query, (resolved_mode, transaction_ref, paid_timestamp, bill_id))
    return get_bill_by_id(bill_id)
