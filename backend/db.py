# Manages MySQL database connections and cursor context lifecycles using Config.
# Contains no SQL queries; solely provides connection pooling/opening helpers for models.
from contextlib import contextmanager
import certifi
import mysql.connector

try:
    from config import Config
except ImportError:
    from backend.config import Config


def get_db_connection():
    """Open and return a new MySQL database connection configured from Config."""
    params = {
        "host": Config.DB_HOST,
        "port": Config.DB_PORT,
        "user": Config.DB_USER,
        "password": Config.DB_PASSWORD,
        "database": Config.DB_NAME,
        "connection_timeout": 10,
        "autocommit": False,
    }
    if Config.DB_SSL_CA or Config.DB_SSL_VERIFY:
        params["ssl_ca"] = Config.DB_SSL_CA or certifi.where()
        params["ssl_verify_cert"] = True
    return mysql.connector.connect(**params)


@contextmanager
def get_db_cursor(dictionary: bool = True, commit: bool = False):
    """Yield a managed MySQL cursor and close cursor/connection cleanly on exit."""
    conn = get_db_connection()
    cursor = conn.cursor(dictionary=dictionary)
    try:
        yield cursor
        if commit:
            conn.commit()
    except Exception:
        if commit:
            conn.rollback()
        raise
    finally:
        cursor.close()
        conn.close()
