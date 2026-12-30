"""Append-only accounting for internal, non-blockchain PiccoWallet balances."""
from contextlib import closing
import re
import time
from fractions import Fraction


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
CREATE TABLE IF NOT EXISTS swaps (
    debit INTEGER PRIMARY KEY REFERENCES ledger(id),
    credit INTEGER UNIQUE NOT NULL REFERENCES ledger(id),
    fee TEXT NOT NULL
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
CREATE TABLE IF NOT EXISTS first_receipts (
    telegram_id INTEGER PRIMARY KEY,
    receipt INTEGER NOT NULL UNIQUE REFERENCES ledger(id),
    review INTEGER UNIQUE REFERENCES admin_log(id)
);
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


class ExternalRecipient(LedgerError):
    code = "external_recipient"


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
    if len(recipient) > 12 and not recipient.startswith(("@", "PiC")):
        raise ExternalRecipient(400, "Внешний адрес. Перевод не отправлен.")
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


def record_first_receipt(db, account_id, entry):
    """Run in the posting transaction. Never enqueue historical balances on upgrade."""
    db.execute("""
        INSERT INTO first_receipts(telegram_id,receipt)
        SELECT ?,? WHERE NOT EXISTS (
            SELECT 1 FROM wallets w JOIN ledger l ON l.recipient=w.address
            WHERE w.telegram_id=? AND l.id<?
        ) ON CONFLICT(telegram_id) DO NOTHING
    """, (account_id, entry, account_id, entry))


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
            receiver = resolve_recipient(db, source, recipient)
            target = receiver["address"]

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
            if receiver["telegram_id"] != account_id:
                record_first_receipt(db, receiver["telegram_id"], entry.lastrowid)
            return operation_data(db.execute(OPERATIONS + " WHERE ledger.id = ?", (entry.lastrowid,)).fetchone())

    def swap(self, actor, body, commit=False):
        import market
        address, src, dst = (body.get(k) for k in ("source", "currency", "target"))
        units = amount_units(src, body.get("amount"))
        key = body.get("request_id")
        if not isinstance(dst, str) or dst not in PRECISION or dst == src:
            raise LedgerError(400, "Выбери другую валюту.")
        if not isinstance(key, str) or not REQUEST_ID.fullmatch(key):
            raise LedgerError(400, "Создай запрос заново.")
        prices = market.usd_prices()
        with closing(self.wallets.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            check_active(db, actor)
            owned_wallet(db, actor, address)
            old = db.execute("""SELECT d.currency, d.units, c.currency target, c.units output, s.fee
                FROM ledger d LEFT JOIN swaps s ON s.debit=d.id LEFT JOIN ledger c ON c.id=s.credit
                WHERE d.source=? AND d.request_id=?""", (address, key)).fetchone()
            if old:
                if (old["currency"], old["units"], old["target"]) != (src, str(units), dst):
                    raise LedgerError(409, "Запрос уже использован.")
                return dict(receive=format_units(dst, int(old["output"])), fee=old["fee"])
            if balance_units(db, address)[src] < units:
                raise LedgerError(409, "Недостаточно средств.")
            if any(k not in prices or time.time()-prices[k]["time"] > 120 for k in (src,dst)):
                raise LedgerError(503, "Нет свежего курса. Попробуй позже.")
            rate = Fraction(prices[src]["price"]) / Fraction(prices[dst]["price"])
            # 0.5%, rounded up to the smallest source unit
            fee = (units + 199) // 200
            output = (units-fee) * rate * 10**PRECISION[dst] // 10**PRECISION[src]
            if units < 200 or output <= 0:
                raise LedgerError(400, "Увеличь сумму обмена.")
            result = dict(receive=format_units(dst, output), fee=format_units(src, fee))
            if commit:
                if body.get("receive") != result["receive"]:
                    raise LedgerError(409, "Курс изменился. Пересчитай сумму.")
                debit = db.execute("INSERT INTO ledger(source,currency,units,request_id) VALUES(?,?,?,?)",
                                   (address,src,str(units),key)).lastrowid
                credit = db.execute("INSERT INTO ledger(recipient,currency,units) VALUES(?,?,?)",
                                    (address,dst,str(output))).lastrowid
                db.execute("INSERT INTO swaps VALUES(?,?,?)", (debit,credit,result["fee"]))
            return result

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
                """SELECT l.*, x.fee swap_fee, x.debit swap_id, s.username AS sender_name, r.username AS receiver_name,
                          EXISTS(SELECT 1 FROM admin_log WHERE reverses=l.id) AS reversed,
                          EXISTS(SELECT 1 FROM admin_log WHERE entry=l.id AND reverses IS NOT NULL) AS reversal
                   FROM ledger l LEFT JOIN swaps x ON l.id IN (x.debit,x.credit) LEFT JOIN wallets s ON s.address=l.source
                   LEFT JOIN wallets r ON r.address=l.recipient
                   WHERE l.source=? OR l.recipient=? ORDER BY l.id DESC LIMIT 50""",
                (address, address),
            )
            history = [
                {**operation_data(row), "swap": bool(row["swap_id"]),
                 "fee": row["swap_fee"] if row["swap_id"] == row["id"] else "0", "direction": "out" if row["source"] == address else "in",
                 "source": row["source"], "recipient": row["recipient"],
                 "reversed": bool(row["reversed"]), "reversal": bool(row["reversal"])}
                for row in rows
            ]
            first = db.execute("SELECT receipt,review FROM first_receipts WHERE telegram_id=?",
                               (account_id,)).fetchone()
            for item in history:
                if first and first["receipt"] == item["id"] and not item["reversed"]:
                    item["receipt_review"] = "checked" if first["review"] else "pending"
                if item["swap"] and item["direction"] == "out":
                    credit = db.execute(
                        "SELECT currency, units FROM swaps JOIN ledger ON id=credit WHERE debit=?",
                        (item["id"],),
                    ).fetchone()
                    item.update(target=credit["currency"],
                                received=format_units(credit["currency"], int(credit["units"])))
        return {
            "balances": {currency: format_units(currency, units) for currency, units in balances.items()},
            "history": history,
        }

