"""Owner-only actions for the internal ledger."""
from contextlib import closing
import json

from ledger import (LedgerError, OPERATIONS, REQUEST_ID, amount_units, balance_units,
                    format_units, operation_data)


class Admin:
    def __init__(self, wallets, owner):
        self.wallets = wallets
        self.owner = owner

    def allowed(self, actor):
        return type(self.owner) is int and self.owner > 0 and actor == self.owner

    def authorize(self, actor):
        if not self.allowed(actor):
            raise LedgerError(403, "Требуются права администратора.")

    def dashboard(self, actor):
        self.authorize(actor)
        with closing(self.wallets.connect()) as db, db:
            db.execute("BEGIN")
            blocked = {r["target"] for r in db.execute("""
                SELECT target FROM admin_log WHERE action='block'
                AND id IN (SELECT MAX(id) FROM admin_log WHERE action IN ('block','unblock') GROUP BY target)
            """)}
            wallets = [dict(row, blocked=row["telegram_id"] in blocked)
                       for row in db.execute("SELECT telegram_id, username, address FROM wallets ORDER BY rowid DESC")]
            return {"wallets": wallets, "owner": actor}

    def details(self, actor, address):
        self.authorize(actor)
        with closing(self.wallets.connect()) as db, db:
            db.execute("BEGIN")
            target = db.execute("SELECT telegram_id FROM wallets WHERE address=?", (address,)).fetchone()
            if not target:
                raise LedgerError(404, "Кошелёк не найден.")
            balances = balance_units(db, address)
            history = []
            for row in db.execute(OPERATIONS + """
                WHERE ledger.source=? OR ledger.recipient=? ORDER BY ledger.id DESC LIMIT 50
            """, (address, address)):
                event = db.execute("SELECT reason, reverses FROM admin_log WHERE entry=?", (row["id"],)).fetchone()
                reversed_entry = db.execute("SELECT 1 FROM admin_log WHERE reverses=?", (row["id"],)).fetchone()
                history.append(dict(operation_data(row), reason=event["reason"] if event else "",
                                    reverses=event["reverses"] if event else None,
                                    reversed=bool(reversed_entry)))
            audit = [dict(r) for r in db.execute("""
                SELECT action, reason, created_at, entry, reverses, actor FROM admin_log
                WHERE target=? ORDER BY id DESC LIMIT 50
            """, (target[0],))]
            return {"balances": {c: format_units(c, n) for c, n in balances.items() if n},
                    "history": history, "audit": audit}

    def apply(self, actor, body):
        self.authorize(actor)
        key = body.get("request_id")
        reason = body.get("reason")
        action = body.get("action")
        address = body.get("address")
        if not isinstance(key, str) or not REQUEST_ID.fullmatch(key):
            raise LedgerError(400, "Недопустимый номер запроса.")
        if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 250:
            raise LedgerError(400, "Заполни основание действия.")
        if not isinstance(address, str) or action not in ("credit", "debit", "reverse", "block", "unblock"):
            raise LedgerError(400, "Проверь действие и кошелёк.")
        payload = json.dumps(body, sort_keys=True)
        with closing(self.wallets.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            prior = db.execute("SELECT id, payload, actor FROM admin_log WHERE request_key=?", (key,)).fetchone()
            if prior:
                if prior["payload"] != payload or prior["actor"] != actor:
                    raise LedgerError(409, "Номер запроса уже использован.")
                return {"id": prior["id"]}
            wallet = db.execute("SELECT telegram_id FROM wallets WHERE address=?", (address,)).fetchone()
            if not wallet:
                raise LedgerError(404, "Кошелёк не найден.")
            target = wallet["telegram_id"]
            entry = reverses = None
            if action in ("block", "unblock"):
                if actor == target:
                    raise LedgerError(409, "Нельзя заблокировать владельца.")
            else:
                if action == "reverse":
                    reverses = body.get("entry")
                    if type(reverses) is not int or not 0 < reverses < 2**63:
                        raise LedgerError(400, "Проверь номер операции.")
                    original = db.execute("SELECT * FROM ledger WHERE id=?", (reverses,)).fetchone()
                    if not original or address not in (original["source"], original["recipient"]):
                        raise LedgerError(404, "Операция не найдена.")
                    if db.execute("SELECT 1 FROM admin_log WHERE reverses=? OR (entry=? AND reverses IS NOT NULL)",
                                  (reverses, reverses)).fetchone():
                        raise LedgerError(409, "Операция уже отменена или сама является отменой.")
                    source, recipient = original["recipient"], original["source"]
                    currency, units = original["currency"], int(original["units"])
                else:
                    currency = body.get("currency")
                    units = amount_units(currency, body.get("amount"))
                    source, recipient = (address, None) if action == "debit" else (None, address)
                if source and balance_units(db, source)[currency] < units:
                    raise LedgerError(409, "Недостаточно средств для этой операции.")
                entry = db.execute(
                    "INSERT INTO ledger(source,recipient,currency,units) VALUES(?,?,?,?)",
                    (source, recipient, currency, str(units)),
                ).lastrowid
            log = db.execute("""
                INSERT INTO admin_log(actor,request_key,payload,action,target,reason,entry,reverses)
                VALUES(?,?,?,?,?,?,?,?)
            """, (actor, key, payload, action, target, reason.strip(), entry, reverses))
            return {"id": log.lastrowid}

