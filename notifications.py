"""Telegram receipts for internal ledger operations. One worker per Bothost volume."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from html import escape
import time
import logging

import bot
from ledger import PRECISION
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


def display_units(code, units):
    value = int(units)
    scale = 10 ** PRECISION[code]
    if 0 < value * 100 < scale:
        return "&lt; 0,01"
    cents = (value * 100 + scale // 2) // scale
    return f"{cents // 100},{cents % 100:02d}".rstrip("0").rstrip(",")


def receipt(row, app_url):
    if row["swap_credit"] is not None:
        paid = display_units(row["currency"], row["units"])
        received = display_units(row["swap_currency"], row["swap_units"])
        stamp = datetime.fromisoformat(row["created_at"].replace("Z", "+00:00"))
        local = stamp.astimezone(timezone(timedelta(hours=3)))
        text = "<b>Обмен валют</b>\n<b>−{} {} → +{} {}</b>\n\n{} МСК".format(
            paid, row["currency"], received, row["swap_currency"], f"{local:%d.%m.%Y · %H:%M:%S}")
        return receipt_params(row["chat"], text, app_url)
    outgoing = row["chat"] == row["sender"]
    own = outgoing and row["chat"] == row["receiver"]
    if row["reverses"]:
        title = "Отмена операции"
    elif own:
        title = "Перевод между своими кошельками"
    elif not row["sender"]:
        title = "Начисление администратором"
    elif not row["receiver"]:
        title = "Списание администратором"
    else:
        title = "Внутренний перевод · отправлено" if outgoing else "Внутренний перевод · получено"
    sign = "" if own else "−" if outgoing else "+"
    amount = display_units(row["currency"], row["units"])
    currency = "GRAM (TON)" if row["currency"] == "GRAM" else row["currency"]
    if outgoing and row["sender"] and row["receiver"] and not own and not row["reverses"]:
        currency += " 💎"
    lines = [f"<b>{title}</b>", f"<b>{sign}{amount} {currency}</b>", ""]
    if row["receiver_name"]:
        lines.append(f"Кому  <code>@{escape(row['receiver_name'])}</code>")
    stamp = datetime.fromisoformat(row["created_at"].replace("Z", "+00:00"))
    local = stamp.astimezone(timezone(timedelta(hours=3)))
    lines.extend(["", f"{local:%d.%m.%Y · %H:%M:%S} МСК"])
    return receipt_params(row["chat"], "\n".join(lines), app_url)


def receipt_params(chat, text, app_url):
    params = dict(chat_id=chat, text=text, parse_mode="HTML")
    if app_url == bot.APP_LINK:
        params["reply_markup"] = {"inline_keyboard": [[
            {"text": "Открыть RunoWallet", "url": bot.APP_LINK}
        ]]}
    return params


def deliver_one(wallets, api, app_url=""):
    with closing(wallets.connect()) as db:
        row = db.execute("""
            SELECT q.*, l.currency, l.units, l.created_at, a.reverses,
                   sw.credit AS swap_credit, cl.currency AS swap_currency, cl.units AS swap_units,
                   s.username AS sender_name, s.telegram_id AS sender,
                   r.username AS receiver_name, r.telegram_id AS receiver
            FROM notification_queue q JOIN ledger l ON l.id=q.entry
            LEFT JOIN wallets s ON s.address=l.source
            LEFT JOIN wallets r ON r.address=l.recipient
            LEFT JOIN admin_log a ON a.entry=q.entry
            LEFT JOIN swaps sw ON sw.debit=q.entry
            LEFT JOIN ledger cl ON cl.id=sw.credit
            WHERE q.due <= ? ORDER BY q.due, q.entry LIMIT 1
        """, (int(time.time()),)).fetchone()
        if not row:
            return False
        entry = row["entry"]
        if row["swap_credit"] is None and db.execute("SELECT 1 FROM swaps WHERE credit=?", (entry,)).fetchone():
            with db:
                db.execute("DELETE FROM notification_queue WHERE entry=?", (entry,))
            return True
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
            logging.debug("Receipt undeliverable (%s)", exc.code)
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
                    logging.debug("Receipt worker stopped: unexpected bot identity")
                    return
                verified = True
            busy = deliver_one(wallets, api, bot.APP_LINK if cfg.get("main_app") else "")
            time.sleep(0.06 if busy else 1)
        except Exception as error:
            logging.debug("Receipt worker: %s", type(error).__name__)
            time.sleep(5)
