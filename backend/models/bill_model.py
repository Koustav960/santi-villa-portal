# Provides SQL-backed operations for inserting, updating, querying, locking, and settling monthly bills.
# Supports FOR UPDATE row locks, PENDING_VERIFICATION/UPI_UTR metadata, pagination, and 15-min Undo.
from datetime import datetime, timedelta, timezone

try:
    from config import Config
    from db import get_db_cursor
except ImportError:
    from backend.config import Config
    from backend.db import get_db_cursor

_IST = timezone(timedelta(hours=5, minutes=30))
SUPPORTED_PAYMENT_MODES = ("CASH", "UPI", "UPI_UTR")
UNPAID_BILL_STATUSES = ("PENDING", "UNPAID")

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
        mb.utr_number,
        mb.payment_app,
        mb.paid_to_upi_id,
        mb.transaction_ref,
        mb.utr_submitted_at,
        mb.paid_at
    FROM monthly_bills mb
    JOIN boarders b ON mb.boarder_id = b.id
    JOIN rooms r ON b.room_id = r.id
"""


def _now_ist_naive() -> datetime:
    """Return current India Standard Time wall-clock datetime."""
    return datetime.now(_IST).replace(tzinfo=None)


def _resolve_payment_mode(payment_mode: str | None) -> str:
    """Validate and return a normalized payment mode, defaulting to Config.DEFAULT_PAYMENT_MODE."""
    mode = (payment_mode or Config.DEFAULT_PAYMENT_MODE).upper()
    if mode not in SUPPORTED_PAYMENT_MODES:
        raise ValueError(f"Unsupported payment mode '{mode}'. Expected one of {SUPPORTED_PAYMENT_MODES}.")
    return mode


def get_unpaid_previous_due(boarder_id: int, billing_month: str, cursor=None) -> float:
    """Sum unpaid charges from earlier PENDING/UNPAID months (< billing_month) without double-counting."""
    query = """
        SELECT COALESCE(SUM(rent + electricity_share + water_share + food_charge), 0) AS due
        FROM monthly_bills
        WHERE boarder_id = %s
          AND billing_month < %s
          AND status IN ('PENDING', 'UNPAID')
    """
    if cursor is not None:
        cursor.execute(query, (boarder_id, billing_month))
        row = cursor.fetchone()
    else:
        with get_db_cursor() as own_cursor:
            own_cursor.execute(query, (boarder_id, billing_month))
            row = own_cursor.fetchone()
    return float(row["due"] if row and row["due"] is not None else 0.0)


def get_all_unpaid_dues_for_boarder(boarder_id: int, cursor=None) -> tuple[float, list[dict]]:
    """Return total unpaid charges and list of unpaid bill rows for move-out settlement."""
    query = f"""
        {_BILL_SELECT}
        WHERE mb.boarder_id = %s
          AND mb.status IN ('PENDING', 'UNPAID')
        ORDER BY mb.billing_month ASC
    """
    if cursor is not None:
        cursor.execute(query, (boarder_id,))
        rows = cursor.fetchall()
    else:
        with get_db_cursor() as own_cursor:
            own_cursor.execute(query, (boarder_id,))
            rows = own_cursor.fetchall()

    total_due = sum(
        float(r["rent"] or 0)
        + float(r["electricity_share"] or 0)
        + float(r["water_share"] or 0)
        + float(r["food_charge"] or 0)
        for r in rows
    )
    return round(total_due, 2), rows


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
    cursor=None,
) -> dict:
    """Insert a bill or update charges while keeping PAID / PENDING_VERIFICATION bills protected."""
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
            rent = IF(status IN ('PAID', 'PENDING_VERIFICATION'), rent, VALUES(rent)),
            electricity_share = IF(status IN ('PAID', 'PENDING_VERIFICATION'), electricity_share, VALUES(electricity_share)),
            water_share = IF(status IN ('PAID', 'PENDING_VERIFICATION'), water_share, VALUES(water_share)),
            food_charge = IF(status IN ('PAID', 'PENDING_VERIFICATION'), food_charge, VALUES(food_charge)),
            previous_due = IF(status IN ('PAID', 'PENDING_VERIFICATION'), previous_due, VALUES(previous_due)),
            total_amount = IF(status IN ('PAID', 'PENDING_VERIFICATION'), total_amount, VALUES(total_amount)),
            status = IF(status IN ('PAID', 'PENDING_VERIFICATION'), status, VALUES(status)),
            payment_mode = IF(status IN ('PAID', 'PENDING_VERIFICATION'), payment_mode, VALUES(payment_mode))
    """
    params = (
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
    )
    if cursor is not None:
        cursor.execute(query, params)
        return get_bill_by_boarder_and_month(boarder_id, billing_month, cursor=cursor)

    with get_db_cursor(commit=True) as own_cursor:
        own_cursor.execute(query, params)
    return get_bill_by_boarder_and_month(boarder_id, billing_month)


def get_bill_by_id(bill_id: int, cursor=None, for_update: bool = False) -> dict | None:
    """Return a single monthly bill by ID, optionally locking the row with FOR UPDATE."""
    lock_clause = " FOR UPDATE" if for_update else ""
    query = f"{_BILL_SELECT} WHERE mb.id = %s{lock_clause}"
    if cursor is not None:
        cursor.execute(query, (bill_id,))
        return cursor.fetchone()
    with get_db_cursor() as own_cursor:
        own_cursor.execute(query, (bill_id,))
        return own_cursor.fetchone()


def get_bill_by_boarder_and_month(
    boarder_id: int,
    billing_month: str,
    cursor=None,
    for_update: bool = False,
) -> dict | None:
    """Return a single monthly bill for a boarder and month, optionally locked FOR UPDATE."""
    lock_clause = " FOR UPDATE" if for_update else ""
    query = f"{_BILL_SELECT} WHERE mb.boarder_id = %s AND mb.billing_month = %s{lock_clause}"
    if cursor is not None:
        cursor.execute(query, (boarder_id, billing_month))
        return cursor.fetchone()
    with get_db_cursor() as own_cursor:
        own_cursor.execute(query, (boarder_id, billing_month))
        return own_cursor.fetchone()


def _build_month_filter_sql(
    billing_month: str,
    status: str = "ALL",
    floor: str = "ALL",
    room_no: str = "ALL",
    food: str = "ALL",
    search: str = "",
) -> tuple[str, list]:
    """Build parameterized WHERE clauses for Admin monthly ledger filtering & CSV export."""
    where_parts = [
        "mb.billing_month = %s",
        "(b.is_active = TRUE OR mb.status = 'PAID')",
    ]
    params: list = [billing_month]

    norm_status = str(status or "ALL").strip().upper()
    if norm_status in ("PENDING", "UNPAID"):
        where_parts.append("mb.status IN ('PENDING', 'UNPAID')")
    elif norm_status in ("PENDING_VERIFICATION", "PAID"):
        where_parts.append("mb.status = %s")
        params.append(norm_status)

    norm_floor = str(floor or "ALL").strip()
    if norm_floor and norm_floor != "ALL":
        where_parts.append("r.floor = %s")
        params.append(norm_floor)

    norm_room = str(room_no or "ALL").strip()
    if norm_room and norm_room != "ALL":
        where_parts.append("r.room_no = %s")
        params.append(norm_room)

    norm_food = str(food or "ALL").strip().upper()
    if norm_food == "OPT_IN":
        where_parts.append("b.food_opt_in = TRUE")
    elif norm_food == "OPT_OUT":
        where_parts.append("b.food_opt_in = FALSE")

    norm_search = str(search or "").strip()
    if norm_search:
        like_term = f"%{norm_search}%"
        where_parts.append("(b.name LIKE %s OR b.phone LIKE %s OR r.room_no LIKE %s OR mb.utr_number LIKE %s)")
        params.extend([like_term, like_term, like_term, like_term])

    return " AND ".join(where_parts), params


def get_bills_by_month(
    billing_month: str,
    status: str = "ALL",
    floor: str = "ALL",
    room_no: str = "ALL",
    food: str = "ALL",
    search: str = "",
) -> list[dict]:
    """Return all matching active/paid bills for a billing_month (CSV export & WhatsApp summaries)."""
    where_sql, params = _build_month_filter_sql(
        billing_month=billing_month,
        status=status,
        floor=floor,
        room_no=room_no,
        food=food,
        search=search,
    )
    query = f"""
        {_BILL_SELECT}
        WHERE {where_sql}
        ORDER BY CAST(r.room_no AS UNSIGNED), r.room_no, b.name
    """
    with get_db_cursor() as cursor:
        cursor.execute(query, tuple(params))
        return cursor.fetchall()


def query_bills_by_month_paginated(
    billing_month: str,
    page: int = 1,
    limit: int = 20,
    status: str = "ALL",
    floor: str = "ALL",
    room_no: str = "ALL",
    food: str = "ALL",
    search: str = "",
    cursor=None,
) -> tuple[list[dict], int, dict]:
    """Return paginated ledger rows, filtered total count, and full-month Cash/UPI KPIs."""
    where_sql, params = _build_month_filter_sql(
        billing_month=billing_month,
        status=status,
        floor=floor,
        room_no=room_no,
        food=food,
        search=search,
    )
    offset = max(0, (max(1, int(page)) - 1) * max(1, int(limit)))

    count_query = f"""
        SELECT COUNT(*) AS total
        FROM monthly_bills mb
        JOIN boarders b ON mb.boarder_id = b.id
        JOIN rooms r ON b.room_id = r.id
        WHERE {where_sql}
    """
    summary_query = """
        SELECT
            COALESCE(SUM(mb.total_amount), 0) AS total_due,
            COALESCE(SUM(CASE WHEN mb.status = 'PAID' THEN mb.total_amount ELSE 0 END), 0) AS collected,
            COALESCE(SUM(CASE WHEN mb.status = 'PAID' AND mb.payment_mode = 'CASH' THEN mb.total_amount ELSE 0 END), 0) AS collected_cash,
            COALESCE(SUM(CASE WHEN mb.status = 'PAID' AND mb.payment_mode IN ('UPI', 'UPI_UTR') THEN mb.total_amount ELSE 0 END), 0) AS collected_upi,
            COALESCE(SUM(CASE WHEN mb.status <> 'PAID' THEN mb.total_amount ELSE 0 END), 0) AS pending,
            COALESCE(SUM(CASE WHEN b.food_opt_in = TRUE THEN 1 ELSE 0 END), 0) AS food_opt_in_count,
            COALESCE(SUM(CASE WHEN mb.status IN ('PENDING', 'UNPAID') THEN 1 ELSE 0 END), 0) AS unpaid_count,
            COALESCE(SUM(CASE WHEN mb.status = 'PENDING_VERIFICATION' THEN 1 ELSE 0 END), 0) AS pending_verification_count,
            COUNT(*) AS total_bills
        FROM monthly_bills mb
        JOIN boarders b ON mb.boarder_id = b.id
        WHERE mb.billing_month = %s
          AND (b.is_active = TRUE OR mb.status = 'PAID')
    """
    data_query = f"""
        {_BILL_SELECT}
        WHERE {where_sql}
        ORDER BY CAST(r.room_no AS UNSIGNED), r.room_no, b.name
        LIMIT %s OFFSET %s
    """

    if cursor is not None:
        cursor.execute(count_query, tuple(params))
        total = int((cursor.fetchone() or {}).get("total") or 0)

        cursor.execute(summary_query, (billing_month,))
        summary_row = cursor.fetchone() or {}

        cursor.execute(data_query, tuple(params) + (int(limit), int(offset)))
        rows = cursor.fetchall()
        return rows, total, summary_row

    with get_db_cursor() as own_cursor:
        own_cursor.execute(count_query, tuple(params))
        total = int((own_cursor.fetchone() or {}).get("total") or 0)

        own_cursor.execute(summary_query, (billing_month,))
        summary_row = own_cursor.fetchone() or {}

        own_cursor.execute(data_query, tuple(params) + (int(limit), int(offset)))
        rows = own_cursor.fetchall()

    return rows, total, summary_row


def delete_pending_bills_for_boarder(boarder_id: int) -> int:
    """Remove unpaid bills when a boarder is deactivated, preserving PAID/verification history."""
    query = "DELETE FROM monthly_bills WHERE boarder_id = %s AND status IN ('PENDING', 'UNPAID')"
    with get_db_cursor(commit=True) as cursor:
        cursor.execute(query, (boarder_id,))
        return cursor.rowcount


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


def query_bills_by_boarder_paginated(
    boarder_id: int,
    max_visible_month: str | None = None,
    page: int = 1,
    limit: int = 20,
    status: str = "ALL",
    search: str = "",
    cursor=None,
) -> tuple[list[dict], int, dict | None]:
    """Return paginated student bills, total count, and latest visible bill (current_bill)."""
    base_where = ["mb.boarder_id = %s"]
    base_params: list = [boarder_id]
    if max_visible_month:
        base_where.append("mb.billing_month <= %s")
        base_params.append(max_visible_month)

    filter_where = list(base_where)
    filter_params = list(base_params)

    norm_status = str(status or "ALL").strip().upper()
    if norm_status in ("PENDING", "UNPAID"):
        filter_where.append("mb.status IN ('PENDING', 'UNPAID')")
    elif norm_status in ("PENDING_VERIFICATION", "PAID"):
        filter_where.append("mb.status = %s")
        filter_params.append(norm_status)

    norm_search = str(search or "").strip()
    if norm_search:
        like_term = f"%{norm_search}%"
        filter_where.append(
            "(mb.billing_month LIKE %s OR mb.payment_mode LIKE %s OR mb.status LIKE %s OR mb.utr_number LIKE %s)"
        )
        filter_params.extend([like_term, like_term, like_term, like_term])

    base_sql = " AND ".join(base_where)
    filter_sql = " AND ".join(filter_where)
    offset = max(0, (max(1, int(page)) - 1) * max(1, int(limit)))

    latest_query = f"""
        {_BILL_SELECT}
        WHERE {base_sql}
        ORDER BY mb.billing_month DESC
        LIMIT 1
    """
    count_query = f"SELECT COUNT(*) AS total FROM monthly_bills mb WHERE {filter_sql}"
    data_query = f"""
        {_BILL_SELECT}
        WHERE {filter_sql}
        ORDER BY mb.billing_month DESC
        LIMIT %s OFFSET %s
    """

    if cursor is not None:
        cursor.execute(latest_query, tuple(base_params))
        latest_bill = cursor.fetchone()

        cursor.execute(count_query, tuple(filter_params))
        total = int((cursor.fetchone() or {}).get("total") or 0)

        cursor.execute(data_query, tuple(filter_params) + (int(limit), int(offset)))
        rows = cursor.fetchall()
        return rows, total, latest_bill

    with get_db_cursor() as own_cursor:
        own_cursor.execute(latest_query, tuple(base_params))
        latest_bill = own_cursor.fetchone()

        own_cursor.execute(count_query, tuple(filter_params))
        total = int((own_cursor.fetchone() or {}).get("total") or 0)

        own_cursor.execute(data_query, tuple(filter_params) + (int(limit), int(offset)))
        rows = own_cursor.fetchall()

    return rows, total, latest_bill


def set_bill_pending_verification(
    bill_id: int,
    utr_number: str,
    payment_app: str,
    paid_to_upi_id: str | None = None,
    cursor=None,
) -> dict | None:
    """Update monthly_bills row to PENDING_VERIFICATION with submitted UPI UTR details."""
    now = _now_ist_naive()
    query = """
        UPDATE monthly_bills
        SET status = 'PENDING_VERIFICATION',
            payment_mode = 'UPI_UTR',
            utr_number = %s,
            payment_app = %s,
            paid_to_upi_id = %s,
            transaction_ref = %s,
            utr_submitted_at = %s
        WHERE id = %s
    """
    params = (utr_number, payment_app, paid_to_upi_id or None, utr_number, now, int(bill_id))
    if cursor is not None:
        cursor.execute(query, params)
        return get_bill_by_id(bill_id, cursor=cursor)
    with get_db_cursor(commit=True) as own_cursor:
        own_cursor.execute(query, params)
    return get_bill_by_id(bill_id)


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
    elapsed = (_now_ist_naive() - paid_dt).total_seconds()
    # Allow backward tolerance when existing rows used UTC/server naive clock before IST sync
    if -19805 <= elapsed <= window_seconds:
        return True, max(0, int(window_seconds - max(0.0, elapsed)))
    return False, 0


def mark_bill_pending(
    bill_id: int,
    target_status: str = "PENDING",
    clear_upi_fields: bool = True,
    cursor=None,
) -> dict | None:
    """Revert a mistakenly settled bill back to PENDING or PENDING_VERIFICATION."""
    norm_status = target_status if target_status in ("PENDING", "UNPAID", "PENDING_VERIFICATION") else "PENDING"
    if clear_upi_fields:
        query = """
            UPDATE monthly_bills
            SET status = %s,
                payment_mode = %s,
                utr_number = NULL,
                payment_app = NULL,
                paid_to_upi_id = NULL,
                transaction_ref = NULL,
                paid_at = NULL
            WHERE id = %s
        """
        params = (norm_status, Config.DEFAULT_PAYMENT_MODE, int(bill_id))
    else:
        query = """
            UPDATE monthly_bills
            SET status = %s,
                paid_at = NULL
            WHERE id = %s
        """
        params = (norm_status, int(bill_id))

    if cursor is not None:
        cursor.execute(query, params)
        return get_bill_by_id(bill_id, cursor=cursor)

    with get_db_cursor(commit=True) as own_cursor:
        own_cursor.execute(query, params)
    return get_bill_by_id(bill_id)


def mark_bill_paid(
    bill_id: int,
    payment_mode: str | None = None,
    paid_at: datetime | None = None,
    transaction_ref: str | None = None,
    utr_number: str | None = None,
    payment_app: str | None = None,
    paid_to_upi_id: str | None = None,
    cursor=None,
) -> dict | None:
    """Mark a bill as PAID with resolved payment_mode, UPI metadata, and IST timestamp."""
    resolved_mode = _resolve_payment_mode(payment_mode)
    paid_timestamp = paid_at or _now_ist_naive()
    resolved_utr = utr_number or (transaction_ref if resolved_mode in ("UPI", "UPI_UTR") else None)
    query = """
        UPDATE monthly_bills
        SET status = 'PAID',
            payment_mode = %s,
            utr_number = COALESCE(%s, utr_number),
            payment_app = COALESCE(%s, payment_app),
            paid_to_upi_id = COALESCE(%s, paid_to_upi_id),
            transaction_ref = COALESCE(%s, transaction_ref),
            paid_at = %s
        WHERE id = %s
    """
    params = (
        resolved_mode,
        resolved_utr,
        payment_app,
        paid_to_upi_id,
        transaction_ref or resolved_utr,
        paid_timestamp,
        int(bill_id),
    )
    if cursor is not None:
        cursor.execute(query, params)
        return get_bill_by_id(bill_id, cursor=cursor)

    with get_db_cursor(commit=True) as own_cursor:
        own_cursor.execute(query, params)
    return get_bill_by_id(bill_id)
