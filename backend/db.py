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


def warm_up_pool_async() -> None:
    """Warm up 1 DB TLS connection in a background daemon thread without blocking startup."""
    if not Config.DB_HOST or not Config.DB_USER:
        return

    def _warm():
        try:
            with get_db_cursor(commit=True) as cursor:
                cursor.execute(
                    """
                    SELECT COLUMN_NAME
                    FROM INFORMATION_SCHEMA.COLUMNS
                    WHERE TABLE_SCHEMA = %s
                      AND TABLE_NAME = 'monthly_bills'
                      AND COLUMN_NAME IN ('transaction_ref', 'utr_submitted_at')
                    """,
                    (Config.DB_NAME,),
                )
                existing_cols = {str(r["COLUMN_NAME"]) for r in (cursor.fetchall() or [])}
                if "transaction_ref" not in existing_cols:
                    cursor.execute(
                        "ALTER TABLE monthly_bills ADD COLUMN IF NOT EXISTS transaction_ref VARCHAR(64) NULL"
                    )
                if "utr_submitted_at" not in existing_cols:
                    cursor.execute(
                        "ALTER TABLE monthly_bills ADD COLUMN IF NOT EXISTS utr_submitted_at DATETIME NULL"
                    )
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
