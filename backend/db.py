# Manages MySQL connection pooling (pool_size=3), idle-aware ping, and DB timing metrics.
# Avoids per-query ping/session-reset round-trips to minimize TiDB latency and RU usage.
from contextlib import contextmanager
import threading
import time
import certifi
from flask import g, has_request_context
import mysql.connector
from mysql.connector import Error as MySQLError, OperationalError, InterfaceError, pooling

try:
    from config import Config
except ImportError:
    from backend.config import Config

_POOL_LOCK = threading.Lock()
_LAST_USED_LOCK = threading.Lock()
_CONNECTION_POOL: pooling.MySQLConnectionPool | None = None
_CONNECTION_LAST_USED: dict[int, float] = {}
_IDLE_PING_THRESHOLD_SECONDS = 45.0


def _build_db_params() -> dict:
    """Build MySQL connector parameters including TLS CA verification when enabled."""
    params = {
        "host": Config.DB_HOST,
        "port": Config.DB_PORT,
        "user": Config.DB_USER,
        "password": Config.DB_PASSWORD,
        "database": Config.DB_NAME,
        "connection_timeout": 10,
        "autocommit": True,
        "use_pure": True,
    }
    if Config.DB_SSL_CA or Config.DB_SSL_VERIFY:
        params["ssl_ca"] = Config.DB_SSL_CA or certifi.where()
        params["ssl_verify_cert"] = True
    return params


def _get_pool() -> pooling.MySQLConnectionPool:
    """Lazily initialize and return the thread-safe MySQLConnectionPool (pool_size=3)."""
    global _CONNECTION_POOL
    if _CONNECTION_POOL is None:
        with _POOL_LOCK:
            if _CONNECTION_POOL is None:
                _CONNECTION_POOL = pooling.MySQLConnectionPool(
                    pool_name="santi_villa_pool",
                    pool_size=3,
                    pool_reset_session=False,
                    **_build_db_params(),
                )
    return _CONNECTION_POOL


def _mark_conn_used(conn) -> None:
    """Record monotonic timestamp when a pooled connection was last healthy."""
    with _LAST_USED_LOCK:
        _CONNECTION_LAST_USED[id(conn)] = time.monotonic()


def _should_ping_conn(conn) -> bool:
    """Return True only when a pooled connection has been idle past threshold."""
    with _LAST_USED_LOCK:
        last_ts = _CONNECTION_LAST_USED.get(id(conn))
    if last_ts is None:
        return True
    return (time.monotonic() - last_ts) > _IDLE_PING_THRESHOLD_SECONDS


def _record_db_duration(elapsed_ms: float) -> None:
    """Accumulate DB time in Flask request context for Server-Timing observability."""
    if has_request_context():
        g.db_time_ms = float(getattr(g, "db_time_ms", 0.0)) + max(0.0, elapsed_ms)


def get_db_connection():
    """Check out a pooled MySQL connection and ping only if idle > 45 seconds."""
    pool = _get_pool()
    conn = pool.get_connection()
    if _should_ping_conn(conn):
        try:
            conn.ping(reconnect=True, attempts=1, delay=0)
            _mark_conn_used(conn)
        except MySQLError:
            try:
                conn.close()
            except Exception:
                pass
            reset_pool()
            conn = _get_pool().get_connection()
            conn.ping(reconnect=True, attempts=1, delay=0)
            _mark_conn_used(conn)
    return conn


_SCHEMA_SYNCED = False
_SCHEMA_LOCK = threading.Lock()


def ensure_v2_schema() -> None:
    """Safely add missing v2 columns, indexes, and tables on both MySQL 8/9 and TiDB."""
    global _SCHEMA_SYNCED
    if _SCHEMA_SYNCED:
        return
    with _SCHEMA_LOCK:
        if _SCHEMA_SYNCED:
            return
        with get_db_cursor(commit=True) as cursor:
            cursor.execute(
                """
                SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, DATA_TYPE
                FROM INFORMATION_SCHEMA.COLUMNS
                WHERE TABLE_SCHEMA = %s
                  AND TABLE_NAME IN ('boarders', 'monthly_bills')
                """,
                (Config.DB_NAME,),
            )
            col_rows = cursor.fetchall() or []
            existing_cols: dict[str, dict[str, dict]] = {"boarders": {}, "monthly_bills": {}}
            for r in col_rows:
                tbl = str(r["TABLE_NAME"]).lower()
                col = str(r["COLUMN_NAME"]).lower()
                if tbl in existing_cols:
                    existing_cols[tbl][col] = r

            boarder_additions = [
                ("security_deposit", "DECIMAL(10, 2) NOT NULL DEFAULT 0.00"),
                ("join_date", "DATE NULL"),
                ("moveout_date", "DATE NULL"),
                ("moveout_status", "ENUM('ACTIVE', 'MOVED_OUT') NOT NULL DEFAULT 'ACTIVE'"),
                ("deposit_refunded", "DECIMAL(10, 2) NULL"),
                ("deposit_note", "VARCHAR(255) NULL"),
            ]
            for col_name, col_def in boarder_additions:
                if col_name not in existing_cols["boarders"]:
                    cursor.execute(f"ALTER TABLE boarders ADD COLUMN {col_name} {col_def}")
            if "join_date" not in existing_cols["boarders"] and "joining_date" in existing_cols["boarders"]:
                cursor.execute("UPDATE boarders SET join_date = joining_date WHERE join_date IS NULL AND joining_date IS NOT NULL")

            status_meta = existing_cols["monthly_bills"].get("status")
            if status_meta and "PENDING_VERIFICATION" not in str(status_meta.get("COLUMN_TYPE") or "").upper():
                cursor.execute(
                    "ALTER TABLE monthly_bills MODIFY COLUMN status ENUM('PENDING', 'UNPAID', 'PENDING_VERIFICATION', 'PAID') NOT NULL DEFAULT 'PENDING'"
                )
            pay_mode_meta = existing_cols["monthly_bills"].get("payment_mode")
            if pay_mode_meta and str(pay_mode_meta.get("DATA_TYPE") or "").lower() == "enum":
                cursor.execute(
                    "ALTER TABLE monthly_bills MODIFY COLUMN payment_mode VARCHAR(20) NOT NULL DEFAULT 'CASH'"
                )

            bill_additions = [
                ("utr_number", "VARCHAR(12) NULL"),
                ("payment_app", "VARCHAR(30) NULL"),
                ("paid_to_upi_id", "VARCHAR(100) NULL"),
                ("transaction_ref", "VARCHAR(64) NULL"),
                ("utr_submitted_at", "DATETIME NULL"),
                ("paid_at", "DATETIME NULL"),
            ]
            for col_name, col_def in bill_additions:
                if col_name not in existing_cols["monthly_bills"]:
                    cursor.execute(f"ALTER TABLE monthly_bills ADD COLUMN {col_name} {col_def}")

            cursor.execute(
                """
                SELECT TABLE_NAME, INDEX_NAME
                FROM INFORMATION_SCHEMA.STATISTICS
                WHERE TABLE_SCHEMA = %s
                  AND TABLE_NAME IN ('boarders', 'monthly_bills')
                """,
                (Config.DB_NAME,),
            )
            existing_idx = {
                (str(r["TABLE_NAME"]).lower(), str(r["INDEX_NAME"]).lower())
                for r in (cursor.fetchall() or [])
            }
            index_defs = [
                ("monthly_bills", "idx_bills_boarder_month", "(boarder_id, billing_month)"),
                ("monthly_bills", "idx_bills_month_status", "(billing_month, status)"),
                ("monthly_bills", "idx_bills_status", "(status)"),
                ("boarders", "idx_boarders_room_active", "(room_id, is_active)"),
                ("boarders", "idx_boarders_moveout_status", "(moveout_status)"),
            ]
            for tbl_name, idx_name, idx_cols in index_defs:
                if (tbl_name, idx_name) not in existing_idx:
                    cursor.execute(f"CREATE INDEX {idx_name} ON {tbl_name} {idx_cols}")

            cursor.execute(
                """
                CREATE TABLE IF NOT EXISTS payments (
                    id BIGINT AUTO_INCREMENT PRIMARY KEY,
                    bill_id INT NOT NULL,
                    boarder_id INT NOT NULL,
                    method ENUM('CASH', 'UPI_UTR') NOT NULL DEFAULT 'CASH',
                    amount DECIMAL(10, 2) NOT NULL,
                    utr_number VARCHAR(12) NULL,
                    active_utr VARCHAR(12) NULL UNIQUE,
                    payment_app VARCHAR(30) NULL,
                    paid_to_upi_id VARCHAR(100) NULL,
                    status ENUM('PENDING_VERIFICATION', 'SUCCESS', 'REJECTED', 'UNDONE') NOT NULL,
                    student_note VARCHAR(255) NULL,
                    admin_note VARCHAR(255) NULL,
                    verified_by VARCHAR(100) NULL,
                    verified_at DATETIME NULL,
                    proof_image MEDIUMTEXT NULL,
                    created_at DATETIME NOT NULL,
                    CONSTRAINT fk_payments_bill
                        FOREIGN KEY (bill_id) REFERENCES monthly_bills(id)
                        ON UPDATE CASCADE
                        ON DELETE RESTRICT,
                    CONSTRAINT fk_payments_boarder
                        FOREIGN KEY (boarder_id) REFERENCES boarders(id)
                        ON UPDATE CASCADE
                        ON DELETE RESTRICT,
                    INDEX idx_payments_bill_status (bill_id, status),
                    INDEX idx_payments_boarder (boarder_id),
                    INDEX idx_payments_status_created (status, created_at)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
                """
            )
            cursor.execute(
                """
                SELECT COLUMN_NAME
                FROM INFORMATION_SCHEMA.COLUMNS
                WHERE TABLE_SCHEMA = %s
                  AND TABLE_NAME = 'payments'
                  AND COLUMN_NAME = 'proof_image'
                """,
                (Config.DB_NAME,),
            )
            if not cursor.fetchone():
                cursor.execute("ALTER TABLE payments ADD COLUMN proof_image MEDIUMTEXT NULL")
            cursor.execute(
                """
                CREATE TABLE IF NOT EXISTS audit_logs (
                    id BIGINT AUTO_INCREMENT PRIMARY KEY,
                    actor_role ENUM('ADMIN', 'STUDENT', 'SYSTEM') NOT NULL,
                    actor_id VARCHAR(100) NOT NULL,
                    action VARCHAR(50) NOT NULL,
                    target_table VARCHAR(50) NOT NULL,
                    target_id VARCHAR(50) NOT NULL,
                    old_value TEXT NULL,
                    new_value TEXT NULL,
                    created_at DATETIME NOT NULL,
                    INDEX idx_audit_created_at (created_at),
                    INDEX idx_audit_action (action),
                    INDEX idx_audit_target (target_table, target_id)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
                """
            )
            cursor.execute(
                """
                CREATE TABLE IF NOT EXISTS tickets (
                    id BIGINT AUTO_INCREMENT PRIMARY KEY,
                    boarder_id INT NOT NULL,
                    room_id INT NOT NULL,
                    category ENUM('Wi-Fi', 'Water', 'Electricity', 'Cleaning', 'Other') NOT NULL DEFAULT 'Other',
                    title VARCHAR(120) NOT NULL,
                    description TEXT NOT NULL,
                    status ENUM('OPEN', 'IN_PROGRESS', 'RESOLVED') NOT NULL DEFAULT 'OPEN',
                    admin_note VARCHAR(255) NULL,
                    created_at DATETIME NOT NULL,
                    updated_at DATETIME NOT NULL,
                    CONSTRAINT fk_tickets_boarder
                        FOREIGN KEY (boarder_id) REFERENCES boarders(id)
                        ON UPDATE CASCADE
                        ON DELETE RESTRICT,
                    CONSTRAINT fk_tickets_room
                        FOREIGN KEY (room_id) REFERENCES rooms(id)
                        ON UPDATE CASCADE
                        ON DELETE RESTRICT,
                    INDEX idx_tickets_status_created (status, created_at),
                    INDEX idx_tickets_boarder (boarder_id),
                    INDEX idx_tickets_room (room_id)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
                """
            )
        _SCHEMA_SYNCED = True


def warm_up_pool_async() -> None:
    """Warm up 1 DB TLS connection and ensure v2 schema in a background daemon thread."""
    if not Config.DB_HOST or not Config.DB_USER:
        return

    def _warm():
        try:
            ensure_v2_schema()
        except Exception:
            pass

    thread = threading.Thread(target=_warm, name="db-pool-warmup", daemon=True)
    thread.start()


def reset_pool() -> None:
    """Clear the cached connection pool and idle tracking map."""
    global _CONNECTION_POOL
    with _POOL_LOCK:
        _CONNECTION_POOL = None
    with _LAST_USED_LOCK:
        _CONNECTION_LAST_USED.clear()


@contextmanager
def get_db_cursor(dictionary: bool = True, commit: bool = False):
    """Yield a pooled MySQL cursor with stale-socket retry protection and DB timing."""
    start = time.perf_counter()
    conn = get_db_connection()
    cursor = conn.cursor(dictionary=dictionary)
    try:
        yield cursor
        if commit and getattr(conn, "in_transaction", False):
            conn.commit()
        elif not commit and getattr(conn, "in_transaction", False):
            conn.rollback()
        _mark_conn_used(conn)
    except (OperationalError, InterfaceError):
        if getattr(conn, "in_transaction", False):
            try:
                conn.rollback()
            except Exception:
                pass
        try:
            conn.close()
        except Exception:
            pass
        reset_pool()
        raise
    except Exception:
        if getattr(conn, "in_transaction", False):
            try:
                conn.rollback()
            except Exception:
                pass
        raise
    finally:
        try:
            cursor.close()
        finally:
            try:
                conn.close()
            except Exception:
                pass
        _record_db_duration((time.perf_counter() - start) * 1000.0)


@contextmanager
def get_db_transaction(dictionary: bool = True):
    """Yield a cursor inside an explicit SQL transaction for SELECT ... FOR UPDATE locking."""
    start = time.perf_counter()
    conn = get_db_connection()
    cursor = conn.cursor(dictionary=dictionary)
    try:
        if getattr(conn, "in_transaction", False):
            conn.rollback()
        conn.start_transaction()
        yield cursor
        conn.commit()
        _mark_conn_used(conn)
    except (OperationalError, InterfaceError):
        try:
            conn.rollback()
        except Exception:
            pass
        try:
            conn.close()
        except Exception:
            pass
        reset_pool()
        raise
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        raise
    finally:
        try:
            cursor.close()
        finally:
            try:
                conn.close()
            except Exception:
                pass
        _record_db_duration((time.perf_counter() - start) * 1000.0)
