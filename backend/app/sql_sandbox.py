"""Runs a candidate's SQL against a small sample shop database, safely.

Each run gets a fresh in-memory SQLite database (nothing is shared between candidates or kept),
is read-only once the data is loaded, cannot attach files or change settings, and is stopped
after a short time. Only one statement is allowed.
"""

import sqlite3
import time
from dataclasses import dataclass

MAX_ROWS = 50
MAX_SECONDS = 1.5
MAX_QUERY_CHARS = 4000

_SETUP = """
create table customers (id integer primary key, name text, city text, signed_up date);
create table products (id integer primary key, name text, category text, price real);
create table orders (id integer primary key, customer_id integer references customers(id),
                     ordered_at date, status text);
create table order_items (order_id integer references orders(id), product_id integer references products(id),
                          quantity integer);
create table employees (id integer primary key, name text, manager_id integer references employees(id),
                        department text, salary integer);

insert into customers values
 (1, 'Asha Rao', 'Pune', '2025-03-02'), (2, 'Ben Carter', 'London', '2025-05-17'),
 (3, 'Chen Wei', 'Singapore', '2025-07-21'), (4, 'Diya Shah', 'Mumbai', '2025-08-09'),
 (5, 'Eli Novak', 'London', '2025-10-30'), (6, 'Fatima Khan', 'Pune', '2026-01-12'),
 (7, 'Gabriel Silva', 'Lisbon', '2026-02-03'), (8, 'Hana Sato', 'Tokyo', '2026-02-28');

insert into products values
 (1, 'Notebook', 'Stationery', 4.5), (2, 'Fountain pen', 'Stationery', 32.0),
 (3, 'Desk lamp', 'Home', 48.0), (4, 'Coffee beans', 'Grocery', 14.0),
 (5, 'Headphones', 'Electronics', 120.0), (6, 'USB cable', 'Electronics', 9.0),
 (7, 'Plant pot', 'Home', 18.0), (8, 'Green tea', 'Grocery', 7.5);

insert into orders values
 (1, 1, '2026-01-05', 'delivered'), (2, 1, '2026-02-14', 'delivered'), (3, 2, '2026-01-20', 'delivered'),
 (4, 3, '2026-03-02', 'cancelled'), (5, 3, '2026-03-09', 'delivered'), (6, 4, '2026-02-01', 'delivered'),
 (7, 5, '2026-03-15', 'pending'), (8, 2, '2026-03-22', 'delivered'), (9, 4, '2026-03-30', 'cancelled'),
 (10, 6, '2026-04-02', 'delivered'), (11, 1, '2026-04-11', 'delivered'), (12, 7, '2026-04-18', 'delivered');

insert into order_items values
 (1, 1, 3), (1, 4, 2), (2, 5, 1), (3, 2, 1), (3, 1, 2), (4, 3, 1), (5, 6, 4), (5, 8, 2),
 (6, 3, 2), (6, 7, 1), (7, 5, 1), (8, 4, 5), (9, 2, 2), (10, 8, 6), (11, 6, 1), (11, 1, 10), (12, 5, 2);

insert into employees values
 (1, 'Maya Iyer', null, 'Engineering', 210000), (2, 'Noah Brooks', 1, 'Engineering', 150000),
 (3, 'Olivia Park', 1, 'Engineering', 150000), (4, 'Pranav Joshi', 2, 'Engineering', 120000),
 (5, 'Quinn Lee', null, 'Sales', 170000), (6, 'Riya Menon', 5, 'Sales', 95000),
 (7, 'Sam Ortiz', 5, 'Sales', 88000), (8, 'Tara Gill', null, 'Design', 140000);
"""

# Only reading is allowed once the data is in: no writes, no attaching files, no settings.
_ALLOWED = {
    sqlite3.SQLITE_SELECT,
    sqlite3.SQLITE_READ,
    sqlite3.SQLITE_FUNCTION,
    sqlite3.SQLITE_RECURSIVE,
}


@dataclass(frozen=True)
class SqlResult:
    columns: list[str]
    rows: list[list]
    truncated: bool
    error: str | None = None


def schema() -> str:
    return "\n".join(line.strip() for line in _SETUP.split("insert", 1)[0].strip().splitlines())


def run(query: str) -> SqlResult:
    query = query.strip().rstrip(";").strip()
    if not query:
        return SqlResult([], [], False, "Write a query first.")
    if len(query) > MAX_QUERY_CHARS:
        return SqlResult([], [], False, "That query is too long.")
    if not sqlite3.complete_statement(query + ";") or ";" in _strip_strings(query):
        return SqlResult([], [], False, "Run one statement at a time.")
    connection = sqlite3.connect(":memory:")
    try:
        connection.executescript(_SETUP)
        connection.set_authorizer(
            lambda action, *_: sqlite3.SQLITE_OK if action in _ALLOWED else sqlite3.SQLITE_DENY
        )
        deadline = time.monotonic() + MAX_SECONDS
        connection.set_progress_handler(lambda: 1 if time.monotonic() > deadline else 0, 10_000)
        cursor = connection.execute(query)
        columns = [d[0] for d in cursor.description or []]
        rows = cursor.fetchmany(MAX_ROWS + 1)
        return SqlResult(columns, [list(r) for r in rows[:MAX_ROWS]], len(rows) > MAX_ROWS)
    except sqlite3.DatabaseError as error:
        message = str(error)
        if "interrupted" in message:
            message = "The query took too long and was stopped."
        elif "not authorized" in message:
            message = "Only SELECT queries can run on the sample data."
        return SqlResult([], [], False, message)
    finally:
        connection.close()


def _strip_strings(query: str) -> str:
    """The query without quoted text, so a ';' inside a string is not taken as a second statement."""
    out, quote = [], None
    for ch in query:
        if quote:
            if ch == quote:
                quote = None
        elif ch in "'\"":
            quote = ch
        else:
            out.append(ch)
    return "".join(out)
