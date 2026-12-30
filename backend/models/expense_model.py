# Provides SQL-backed CRUD operations for monthly PG operating expenses.
# Keeps expense table queries isolated from routes and net-profit reporting services.
try:
    from db import get_db_cursor
except ImportError:
    from backend.db import get_db_cursor


def create_expense(expense_month: str, category: str, description: str, amount: float) -> dict:
    """Insert a monthly PG expense entry and return the created row."""
    query = """
        INSERT INTO expenses (expense_month, category, description, amount)
        VALUES (%s, %s, %s, %s)
    """
    with get_db_cursor(commit=True) as cursor:
        cursor.execute(query, (expense_month, category, description, amount))
        expense_id = cursor.lastrowid
    return get_expense_by_id(expense_id)


def get_expense_by_id(expense_id: int) -> dict | None:
    """Return a single expense row by ID, or None if missing."""
    query = """
        SELECT id, expense_month, category, description, amount, created_at
        FROM expenses
        WHERE id = %s
    """
    with get_db_cursor() as cursor:
        cursor.execute(query, (expense_id,))
        return cursor.fetchone()


def get_expenses_by_month(expense_month: str, cursor=None) -> list[dict]:
    """Return all expenses for a YYYY-MM month ordered newest first."""
    query = """
        SELECT id, expense_month, category, description, amount, created_at
        FROM expenses
        WHERE expense_month = %s
        ORDER BY id DESC
    """
    if cursor is not None:
        cursor.execute(query, (expense_month,))
        return cursor.fetchall()
    with get_db_cursor() as own_cursor:
        own_cursor.execute(query, (expense_month,))
        return own_cursor.fetchall()


def delete_expense(expense_id: int) -> bool:
    """Delete an expense entry by ID and return True if removed."""
    query = "DELETE FROM expenses WHERE id = %s"
    with get_db_cursor(commit=True) as cursor:
        cursor.execute(query, (expense_id,))
        return cursor.rowcount > 0
