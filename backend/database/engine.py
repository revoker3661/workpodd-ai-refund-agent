import aiosqlite

DB_PATH = "./mock_crm.db"


async def get_db() -> aiosqlite.Connection:
    conn = await aiosqlite.connect(DB_PATH)
    conn.row_factory = aiosqlite.Row
    await conn.execute("PRAGMA journal_mode=WAL")
    await conn.execute("PRAGMA synchronous=NORMAL")
    await conn.execute("PRAGMA foreign_keys=ON")
    return conn


async def init_db():
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute("PRAGMA journal_mode=WAL")
        await db.execute("PRAGMA foreign_keys=ON")

        await db.execute("""
            CREATE TABLE IF NOT EXISTS customers (
                customer_id     TEXT PRIMARY KEY,
                name            TEXT NOT NULL,
                email           TEXT NOT NULL UNIQUE,
                password        TEXT NOT NULL,
                ytd_refund_count INTEGER NOT NULL DEFAULT 0,
                is_flagged      INTEGER NOT NULL DEFAULT 0
            )
        """)

        await db.execute("""
            CREATE TABLE IF NOT EXISTS orders (
                order_id            TEXT PRIMARY KEY,
                customer_id         TEXT NOT NULL,
                product_name        TEXT NOT NULL,
                category            TEXT NOT NULL,
                purchase_date       TEXT NOT NULL,
                amount              REAL NOT NULL,
                condition_reported  TEXT NOT NULL DEFAULT 'good',
                is_final_sale       INTEGER NOT NULL DEFAULT 0,
                status              TEXT NOT NULL DEFAULT 'delivered',
                FOREIGN KEY (customer_id) REFERENCES customers(customer_id)
            )
        """)

        await db.commit()
