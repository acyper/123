"""Owner-only actions for the internal ledger."""
from contextlib import closing
import json

from ledger import (LedgerError, OPERATIONS, REQUEST_ID, amount_units, balance_units,
                    format_units, operation_data, record_first_receipt)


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
            pending = {row["recipient"] for row in db.execute("""
                SELECT l.recipient FROM first_receipts f JOIN ledger l ON l.id=f.receipt
                WHERE f.review IS NULL AND NOT EXISTS (SELECT 1 FROM admin_log WHERE reverses=f.receipt)
            """)}
            wallets = [dict(row, blocked=row["telegram_id"] in blocked, pending_receipt=row["address"] in pending)
                       for row in db.execute("SELECT telegram_id, username, address FROM wallets ORDER BY rowid DESC")]
            totals = {}
            for wallet in wallets:
                if wallet["telegram_id"] == actor:
                    for code, units in balance_units(db, wallet["address"]).items():
                        if units:
                            totals[code] = totals.get(code, 0) + units
            return {"wallets": wallets, "owner": actor,
                    "totals": {c: format_units(c, n) for c, n in totals.items()}}

    def journal(self, actor, filters):
        self.authorize(actor)
        params = {"owner": actor}
        conditions = ["(sender.telegram_id=:owner OR receiver.telegram_id=:owner)"]
        for key, clause in {
            "before": "ledger.id < :before", "id": "ledger.id = :id",
            "currency": "ledger.currency = :currency",
            "kind": "COALESCE(event.action, CASE WHEN ledger.source IS NULL THEN 'credit' WHEN ledger.recipient IS NULL THEN 'debit' ELSE 'transfer' END) = :kind",
            "start": "ledger.created_at >= :start", "end": "ledger.created_at < :end",
            "wallet": "(ledger.source=:wallet OR ledger.recipient=:wallet)",
            "query": """(instr(lower(sender.username),lower(:query)) OR
                         instr(lower(receiver.username),lower(:query)) OR
                         instr(ledger.source,:query) OR instr(ledger.recipient,:query))""",
        }.items():
            value = filters.get(key)
            if value is None or value == "":
                continue
            if key in ("before", "id"):
                if type(value) is not int or not 0 < value < 2**63:
                    raise LedgerError(400, "Неверный номер операции.")
            elif not isinstance(value, str) or len(value) > 100:
                raise LedgerError(400, "Неверный фильтр.")
            conditions.append(clause)
            params[key] = value
        sql = OPERATIONS + """
            LEFT JOIN admin_log event ON event.entry=ledger.id
            WHERE """ + " AND ".join(conditions) + " ORDER BY ledger.id DESC LIMIT 31"
        with closing(self.wallets.connect()) as db, db:
            db.execute("BEGIN")
            rows = db.execute(sql, params).fetchall()
            items = []
            for row in rows[:30]:
                event = db.execute("SELECT * FROM admin_log WHERE entry=?", (row["id"],)).fetchone()
                kind = "transfer" if row["source"] and row["recipient"] else (
                    "credit" if row["recipient"] else "debit")
                item = dict(operation_data(row), source=row["source"], recipient=row["recipient"],
                            kind=event["action"] if event else kind,
                            reason=event["reason"] if event else "")
                if "id" in params:
                    item["actor"] = event["actor"] if event else None
                    item["reverses"] = event["reverses"] if event else None
                    item["balances"] = self.entry_balances(db, row)
                items.append(item)
            return {"items": items, "next": items[-1]["id"] if len(rows) > 30 else None}

    @staticmethod
    def entry_balances(db, row):
        code = row["currency"]
        result = {}
        for side in ("source", "recipient"):
            address = row[side]
            if not address:
                continue
            previous = db.execute("""
                SELECT source, units FROM ledger WHERE id < ? AND currency = ?
                AND (source = ? OR recipient = ?)
            """, (row["id"], code, address, address))
            before = sum(int(r["units"]) * (-1 if r["source"] == address else 1) for r in previous)
            after = before + int(row["units"]) * (-1 if side == "source" else 1)
            result[side] = [format_units(code, n) for n in (before, after)]
        return result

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
            first = db.execute(OPERATIONS + """
                JOIN first_receipts f ON f.receipt=ledger.id
                WHERE ledger.recipient=? AND NOT EXISTS (SELECT 1 FROM admin_log WHERE reverses=f.receipt)
            """, (address,)).fetchone()
            receipt = None
            if first:
                receipt = operation_data(first)
                meta = db.execute("""
                    SELECT original.reason, original.actor, review.created_at AS checked_at
                    FROM first_receipts f
                    LEFT JOIN admin_log original ON original.entry=f.receipt
                    LEFT JOIN admin_log review ON review.id=f.review
                    WHERE f.receipt=?
                """, (first["id"],)).fetchone()
                receipt.update(dict(meta))
            return {"first_receipt": receipt,
                    "balances": {c: format_units(c, n) for c, n in balances.items() if n},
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
        if not isinstance(address, str) or action not in ("credit", "debit", "reverse", "block", "unblock", "check_receipt"):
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
            if action == "check_receipt":
                receipt = body.get("entry")
                if type(receipt) is not int or not 0 < receipt < 2**63:
                    raise LedgerError(400, "Проверь номер операции.")
                if not db.execute("""
                    SELECT 1 FROM first_receipts f JOIN ledger l ON l.id=f.receipt
                    WHERE f.telegram_id=? AND f.receipt=? AND l.recipient=? AND f.review IS NULL
                    AND NOT EXISTS (SELECT 1 FROM admin_log WHERE reverses=f.receipt)
                """, (target, receipt, address)).fetchone():
                    raise LedgerError(409, "Поступление уже сверено или недоступно.")
                reason = f"№{receipt} · {reason.strip()}"
            elif action in ("block", "unblock"):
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
                    if db.execute("SELECT 1 FROM swaps WHERE ? IN (debit,credit)", (reverses,)).fetchone():
                        raise LedgerError(409, "Нельзя отменить одну сторону обмена.")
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
            if action == "credit":
                record_first_receipt(db, target, entry)
            elif action == "check_receipt":
                db.execute("UPDATE first_receipts SET review=? WHERE receipt=?", (log.lastrowid, receipt))
            return {"id": log.lastrowid}

