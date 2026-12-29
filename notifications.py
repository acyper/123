"""Telegram receipts for internal ledger operations. One worker per Bothost volume."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from html import escape
import time

import bot
from ledger import PRECISION, format_units
from market import usd_prices


def install(wallets):
    # Install after ledger migrations. Never enqueue historical rows on startup.
    with closing(wallets.connect()) as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS notification_queue (
                entry INTEGER NOT NULL REFERENCES ledger(id),
                chat INTEGER NOT NULL,
                qualified INTEGER NOT NULL DEFAULT 0,
                due INTEGER NOT NULL DEFAULT 0,
                attempts INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (entry, chat)
            );
            CREATE INDEX IF NOT EXISTS notification_due ON notification_queue(due, entry);
            CREATE TRIGGER IF NOT EXISTS queue_receipt AFTER INSERT ON ledger
            BEGIN
                INSERT INTO notification_queue(entry, chat)
                SELECT DISTINCT NEW.id, telegram_id FROM wallets
                WHERE address IN (NEW.source, NEW.recipient) AND telegram_id > 0;
            END;
        """)


def qualifies(code, units):
    """Compare exact values against 0.1 TON. None means wait for fresh quotes."""
    scale = 10 ** PRECISION[code]
    if code == "GRAM":
        return units * 10 >= scale
    prices = usd_prices()
    now = time.time()
    if any(key not in prices or now - prices[key]["time"] > 120 for key in (code, "GRAM")):
        return None
    # Integer cross products avoid rounding even for 18-decimal assets.
    asset, a = Decimal(prices[code]["price"]).as_integer_ratio()
    ton, b = Decimal(prices["GRAM"]["price"]).as_integer_ratio()
    return units * 10 * asset * b >= scale * ton * a


def receipt(row, app_url):
    outgoing = row["chat"] == row["sender"]
    own = outgoing and row["chat"] == row["receiver"]
    if row["reverses"]:
        title = f"Отмена операции №{row['reverses']}"
    elif own:
        title = "Перевод между своими кошельками"
    elif not row["sender"]:
        title = "Начисление администратором"
    elif not row["receiver"]:
        title = "Списание администратором"
    else:
        title = "Перевод отправлен" if outgoing else "Перевод получен"
    sign = "" if own else "−" if outgoing else "+"
    amount = format_units(row["currency"], int(row["units"])).replace(".", ",")
    currency = "GRAM (TON)" if row["currency"] == "GRAM" else row["currency"]
    lines = [f"<b>{title}</b>", f"<b>{sign}{amount} {currency}</b>", ""]
    for label, name in (("От кого", row["sender_name"]), ("Кому", row["receiver_name"])):
        if name:
            lines.append(f"{label}  <code>@{escape(name)}</code>")
    stamp = datetime.fromisoformat(row["created_at"].replace("Z", "+00:00"))
    local = stamp.astimezone(timezone(timedelta(hours=3)))
    lines.extend(["", f"{local:%d.%m.%Y · %H:%M:%S} МСК",
                  f"<i>Внутренняя операция PiccoWallet №{row['entry']}</i>"])
    params = dict(chat_id=row["chat"], text="\n".join(lines), parse_mode="HTML")
    if app_url and bot.valid_app(app_url):
        params["reply_markup"] = {"inline_keyboard": [[
            {"text": "Открыть PiccoWallet", "web_app": {"url": app_url}}
        ]]}
    return params


def deliver_one(wallets, api, app_url=""):
    with closing(wallets.connect()) as db:
        row = db.execute("""
            SELECT q.*, l.currency, l.units, l.created_at, a.reverses,
                   s.username AS sender_name, s.telegram_id AS sender,
                   r.username AS receiver_name, r.telegram_id AS receiver
            FROM notification_queue q JOIN ledger l ON l.id=q.entry
            LEFT JOIN wallets s ON s.address=l.source
            LEFT JOIN wallets r ON r.address=l.recipient
            LEFT JOIN admin_log a ON a.entry=q.entry
            WHERE q.due <= ? ORDER BY q.due, q.entry LIMIT 1
        """, (int(time.time()),)).fetchone()
        if not row:
            return False
        entry = row["entry"]
        if not row["qualified"]:
            ok = qualifies(row["currency"], int(row["units"]))
            # Freeze one decision for both participants, including retries.
            with db:
                if ok is None:
                    db.execute("UPDATE notification_queue SET due=? WHERE entry=? AND qualified=0",
                               (int(time.time()) + 30, entry))
                    return True
                if not ok:
                    db.execute("DELETE FROM notification_queue WHERE entry=? AND qualified=0", (entry,))
                    return True
                db.execute("UPDATE notification_queue SET qualified=1 WHERE entry=?", (entry,))
        key = (entry, row["chat"])
        # Lease the job, but never hold a write lock during a network call.
        with db:
            claimed = db.execute("""UPDATE notification_queue SET due=?, attempts=attempts+1
                WHERE entry=? AND chat=? AND due=?""", (int(time.time()) + 120, *key, row["due"]))
            if not claimed.rowcount:
                return True
        try:
            api.call("sendMessage", receipt(row, app_url))
        except bot.APIError as exc:
            if exc.code not in (400, 403) and row["attempts"] < 11:
                delay = max(exc.retry_after, min(3600, 5 * 2 ** row["attempts"]))
                with db:
                    db.execute("UPDATE notification_queue SET due=? WHERE entry=? AND chat=?",
                               (int(time.time()) + delay, *key))
                return True
            print(f"Receipt undeliverable (Telegram {exc.code})", flush=True)
        with db:
            db.execute("DELETE FROM notification_queue WHERE entry=? AND chat=?", key)
        return True


def run(wallets, cfg):
    api = bot.Telegram(cfg["token"])
    verified = False
    while True:
        try:
            if not verified:
                if api.call("getMe").get("username", "").lower() not in bot.BOT_USERNAMES:
                    print("Receipt worker stopped: unexpected bot identity", flush=True)
                    return
                verified = True
            busy = deliver_one(wallets, api, cfg.get("mini_app_url"))
            time.sleep(0.06 if busy else 1)
        except Exception as error:
            print(f"Receipt worker: {type(error).__name__}", flush=True)
            time.sleep(5)
