"""Append-only accounting for internal, non-blockchain PiccoWallet balances."""
from contextlib import closing
import re


PRECISION = {
    "GRAM": 9, "USDT": 6, "RUB": 2, "UAH": 2, "BTC": 8, "ETH": 18,
    "SOL": 9, "XRP": 6, "BNB": 18, "USDC": 6, "LTC": 8, "DOGE": 8,
    "TRX": 6, "ADA": 6,
}
REQUEST_ID = re.compile(r"[A-Za-z0-9_-]{16,80}")
AMOUNT = re.compile(r"([0-9]{1,12})(?:\.([0-9]{1,18}))?")
SCHEMA = """
CREATE TABLE IF NOT EXISTS ledger (
    id INTEGER PRIMARY KEY,
    source TEXT REFERENCES wallets(address),
    recipient TEXT REFERENCES wallets(address),
    currency TEXT NOT NULL,
    units TEXT NOT NULL,
    request_id TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK (source IS NULL OR source <> recipient),
    CHECK (source IS NOT NULL OR recipient IS NOT NULL),
    UNIQUE (source, request_id)
);
CREATE TABLE IF NOT EXISTS admin_log (
    id INTEGER PRIMARY KEY,
    actor INTEGER NOT NULL,
    request_key TEXT NOT NULL UNIQUE,
    payload TEXT NOT NULL,
    action TEXT NOT NULL,
    target INTEGER,
    reason TEXT NOT NULL,
    entry INTEGER UNIQUE REFERENCES ledger(id),
    reverses INTEGER UNIQUE REFERENCES ledger(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS admin_target ON admin_log(target, id);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON admin_log
BEGIN SELECT RAISE(ABORT, 'audit is immutable'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON admin_log
BEGIN SELECT RAISE(ABORT, 'audit is immutable'); END;
CREATE INDEX IF NOT EXISTS ledger_source ON ledger (source, id);
CREATE INDEX IF NOT EXISTS ledger_recipient ON ledger (recipient, id);
CREATE TRIGGER IF NOT EXISTS ledger_no_update BEFORE UPDATE ON ledger
BEGIN
    SELECT RAISE(ABORT, 'ledger entries are immutable');
END;
CREATE TRIGGER IF NOT EXISTS ledger_no_delete BEFORE DELETE ON ledger
BEGIN
    SELECT RAISE(ABORT, 'ledger entries are immutable');
END;
"""


class LedgerError(ValueError):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def amount_units(currency, amount):
    if not isinstance(currency, str) or currency not in PRECISION:
        raise LedgerError(400, "Выбери поддерживаемую валюту.")
    match = AMOUNT.fullmatch(amount) if isinstance(amount, str) else None
    scale = PRECISION[currency]
    if not match or len(match[2] or "") > scale:
        raise LedgerError(400, f"Введи сумму с точностью до {scale} знаков после точки.")
    units = int(match[1] + (match[2] or "").ljust(scale, "0"))
    if units <= 0:
        raise LedgerError(400, "Сумма должна быть больше нуля.")
    return units


def format_units(currency, units):
    scale = PRECISION[currency]
    whole, fraction = divmod(units, 10**scale)
    return f"{whole}.{fraction:0{scale}d}".rstrip("0").rstrip(".")


def check_active(db, account_id):
    last = db.execute(
        "SELECT action FROM admin_log WHERE target = ? AND action IN ('block','unblock') ORDER BY id DESC LIMIT 1",
        (account_id,),
    ).fetchone()
    if last and last["action"] == "block":
        raise LedgerError(403, "Операции по этому аккаунту приостановлены.")


def owned_wallet(db, account_id, address):
    if not isinstance(address, str) or not db.execute(
        "SELECT 1 FROM wallets WHERE telegram_id = ? AND address = ?", (account_id, address)
    ).fetchone():
        raise LedgerError(404, "Кошелёк не найден.")


def resolve_recipient(db, source, recipient):
    if not isinstance(recipient, str) or not 1 <= len(recipient.strip()) <= 80:
        raise LedgerError(400, "Укажи имя или внутренний адрес получателя.")
    recipient = recipient.strip()
    wallet = db.execute(
        "SELECT telegram_id, username, address FROM wallets WHERE address = ? OR username = ?",
        (recipient, recipient.removeprefix("@")),
    ).fetchone()
    if wallet is None:
        raise LedgerError(404, "Получатель не найден.")
    if wallet["address"] == source:
        raise LedgerError(400, "Выбери другой кошелёк для перевода.")
    check_active(db, wallet["telegram_id"])
    return wallet


def balance_units(db, address):
    balances = dict.fromkeys(PRECISION, 0)
    for row in db.execute(
        "SELECT source, currency, units FROM ledger WHERE source = ? OR recipient = ?",
        (address, address),
    ):
        sign = -1 if row["source"] == address else 1
        balances[row["currency"]] += sign * int(row["units"])
    return balances


OPERATIONS = """
SELECT ledger.*, sender.username AS sender_name, receiver.username AS receiver_name
FROM ledger
LEFT JOIN wallets AS sender ON sender.address = ledger.source
LEFT JOIN wallets AS receiver ON receiver.address = ledger.recipient
"""


def operation_data(row):
    return {
        "id": row["id"],
        "currency": row["currency"],
        "amount": format_units(row["currency"], int(row["units"])),
        "fee": "0",
        "from": row["sender_name"],
        "to": row["receiver_name"],
        "created_at": row["created_at"],
    }


class Ledger:
    def __init__(self, wallets):
        self.wallets = wallets
        with closing(self.wallets.connect()) as db:
            # Older ledgers required a recipient even for administrative withdrawals.
            old = any(col["name"] == "recipient" and col["notnull"]
                      for col in db.execute("PRAGMA table_info(ledger)"))
            if old:
                db.executescript("""
                    BEGIN IMMEDIATE;
                    ALTER TABLE ledger RENAME TO ledger_v1;
                """ + SCHEMA + """
                    INSERT INTO ledger SELECT * FROM ledger_v1;
                    DROP TABLE ledger_v1;
                """ + SCHEMA + "COMMIT;")
            else:
                db.executescript(SCHEMA)

    def transfer(self, account_id, source, recipient, currency, amount, request_id):
        units = amount_units(currency, amount)
        if not isinstance(request_id, str) or not REQUEST_ID.fullmatch(request_id):
            raise LedgerError(400, "Не удалось подтвердить запрос. Создай перевод заново.")
        with closing(self.wallets.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            check_active(db, account_id)
            owned_wallet(db, account_id, source)
            target = resolve_recipient(db, source, recipient)["address"]

            previous = db.execute(
                OPERATIONS + " WHERE ledger.source = ? AND ledger.request_id = ?",
                (source, request_id),
            ).fetchone()
            if previous is not None:
                if (previous["recipient"], previous["currency"], previous["units"]) != (target, currency, str(units)):
                    raise LedgerError(409, "Запрос уже использован для другого перевода.")
                return operation_data(previous)
            if balance_units(db, source)[currency] < units:
                raise LedgerError(409, "Недостаточно средств.")
            entry = db.execute(
                "INSERT INTO ledger (source, recipient, currency, units, request_id) VALUES (?, ?, ?, ?, ?)",
                (source, target, currency, str(units), request_id),
            )
            return operation_data(db.execute(OPERATIONS + " WHERE ledger.id = ?", (entry.lastrowid,)).fetchone())

    def preview(self, account_id, source, recipient, currency, amount):
        units = amount_units(currency, amount)
        with closing(self.wallets.connect()) as db, db:
            db.execute("BEGIN")
            check_active(db, account_id)
            owned_wallet(db, account_id, source)
            wallet = resolve_recipient(db, source, recipient)
            if balance_units(db, source)[currency] < units:
                raise LedgerError(409, "Недостаточно средств.")
        return {"username": wallet["username"], "address": wallet["address"], "currency": currency, "amount": format_units(currency, units), "fee": "0"}

    def overview(self, account_id, address):
        with closing(self.wallets.connect()) as db, db:
            db.execute("BEGIN")
            owned_wallet(db, account_id, address)
            balances = balance_units(db, address)
            rows = db.execute(
                """SELECT l.*, s.username AS sender_name, r.username AS receiver_name,
                          EXISTS(SELECT 1 FROM admin_log WHERE reverses=l.id) AS reversed,
                          EXISTS(SELECT 1 FROM admin_log WHERE entry=l.id AND reverses IS NOT NULL) AS reversal
                   FROM ledger l LEFT JOIN wallets s ON s.address=l.source
                   LEFT JOIN wallets r ON r.address=l.recipient
                   WHERE l.source=? OR l.recipient=? ORDER BY l.id DESC LIMIT 50""",
                (address, address),
            )
            history = [
                {**operation_data(row), "direction": "out" if row["source"] == address else "in",
                 "source": row["source"], "recipient": row["recipient"],
                 "reversed": bool(row["reversed"]), "reversal": bool(row["reversal"])}
                for row in rows
            ]
        return {
            "balances": {currency: format_units(currency, units) for currency, units in balances.items()},
            "history": history,
        }

