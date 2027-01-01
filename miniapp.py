"""Local RunoWallet Mini App for registration and wallet selection."""
import argparse
import pin
from contextlib import closing
import hmac
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
from pathlib import Path
import re
import secrets
import sqlite3
import time
import webbrowser
from urllib.parse import parse_qsl

from bot import CONFIG, ROOT
from ledger import Ledger, LedgerError, PRECISION, check_active
from admin import Admin
from wallet_api import ServiceError

USERNAME = re.compile(r"[A-Za-z][A-Za-z0-9_]{4,11}")
ICON_PART = r"[\U0001f300-\U0001faff\u2190-\u2bff©®™]\ufe0f?[\U0001f3fb-\U0001f3ff]?"
WALLET_ICON = re.compile(
    rf"(?:{ICON_PART})(?:\u200d{ICON_PART})*|[\U0001f1e6-\U0001f1ff]{{2}}|[0-9#*]\ufe0f?\u20e3"
)
RESERVED = {"admin", "administrator", "support", "picco", "piccowallet", "runo", "runowallet", "runowalletbot", "runosup", "runoapp", "runoappbot", "piccoappbot", "telegram", "system"}
SCHEMA = """
CREATE TABLE IF NOT EXISTS telegram_profiles (
    telegram_id INTEGER PRIMARY KEY, handle TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wallets (
    telegram_id INTEGER NOT NULL,
    slot INTEGER NOT NULL CHECK (slot BETWEEN 1 AND 3),
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    address TEXT NOT NULL UNIQUE,
    PRIMARY KEY (telegram_id, slot)
);
CREATE TABLE IF NOT EXISTS wallet_labels (
    address TEXT PRIMARY KEY REFERENCES wallets(address),
    label TEXT NOT NULL,
    emoji TEXT NOT NULL
);
"""
STATIC = {
    "/broadcast.js": ("miniapp/broadcast.js", "text/javascript; charset=utf-8"),
    "/broadcast.css": ("miniapp/broadcast.css", "text/css; charset=utf-8"),
    "/account.js": ("miniapp/account.js", "text/javascript; charset=utf-8"),
    "/account.css": ("miniapp/account.css", "text/css; charset=utf-8"),
    "/crystal.js": ("miniapp/crystal.js", "text/javascript; charset=utf-8"),
    "/inter-latin.woff2": ("miniapp/vendor/inter-latin.woff2", "font/woff2"),
    "/inter-cyrillic.woff2": ("miniapp/vendor/inter-cyrillic.woff2", "font/woff2"),
    "/ribbon.svg": ("miniapp/ribbon.svg", "image/svg+xml"),
    "/wallet.css": ("miniapp/wallet.css", "text/css; charset=utf-8"),
    "/tokens/RUB.svg": ("assets/tokens/rub.svg", "image/svg+xml"),
    "/preferences.js": ("miniapp/preferences.js", "text/javascript; charset=utf-8"),
    "/language.js": ("miniapp/language.js", "text/javascript; charset=utf-8"),
    "/qrcode.js": ("miniapp/vendor/qrcode.js", "text/javascript; charset=utf-8"),
    "/jsQR.js": ("miniapp/vendor/jsQR.js", "text/javascript; charset=utf-8"),
    "/controls.js": ("miniapp/controls.js", "text/javascript; charset=utf-8"),
    "/": ("miniapp/index.html", "text/html; charset=utf-8"),
    "/app.js": ("miniapp/app.js", "text/javascript; charset=utf-8"),
    "/app.css": ("miniapp/app.css", "text/css; charset=utf-8"),
    "/logo.png": ("assets/brand-icon-blue.png", "image/png"),
    "/runo.svg": ("assets/runo.svg", "image/svg+xml"),
    "/ui-icons.png": ("assets/lucide/ui.png", "image/png"),
}


for bank in ("111", "004", "005", "008"):
    STATIC[f"/payout/bank{bank}"] = (f"assets/payout/bank100000000{bank}.png",
                                    "image/jpeg" if bank=="005" else "image/png")

for mark in ("sbp", "card", "stars"):
    STATIC[f"/payout/{mark}.svg"] = (f"assets/payout/{mark}.svg", "image/svg+xml")

for currency in PRECISION:
    icon = f"assets/tokens/{currency.lower()}.png"
    if (ROOT / icon).is_file():
        STATIC[f"/tokens/{currency}.png"] = (icon, "image/png")


class RequestError(ValueError):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def telegram_id(init_data, token, *, now=None):
    return verified_profile(init_data, token, now=now)[0]


def verified_profile(init_data, token, *, now=None):
    if not init_data or len(init_data) > 8192:
        raise RequestError(401, "Открой RunoWallet из Telegram.")
    try:
        pairs = parse_qsl(init_data, strict_parsing=True, errors="strict", max_num_fields=32)
        fields = dict(pairs)
        if len(pairs) != len(fields):
            raise ValueError
        received = fields.pop("hash")
        if not re.fullmatch(r"[a-f0-9]{64}", received):
            raise ValueError
        check_string = "\n".join(f"{key}={value}" for key, value in sorted(fields.items()))
        secret = hmac.digest(b"WebAppData", token.encode(), "sha256")
        expected = hmac.digest(secret, check_string.encode(), "sha256").hex()
        if not hmac.compare_digest(received, expected):
            raise ValueError
        if not re.fullmatch(r"[0-9]{1,12}", fields["auth_date"]):
            raise ValueError
        age = (time.time() if now is None else now) - int(fields["auth_date"])
        if not -30 <= age <= 3600:
            raise RequestError(401, "Вход устарел. Закрой приложение и открой его снова.")
        user = json.loads(fields["user"])
        account_id = user["id"]
        if type(account_id) is not int or not 0 < account_id < 2**52:
            raise ValueError
    except RequestError:
        raise
    except (ValueError, KeyError, TypeError):
        raise RequestError(401, "Не удалось подтвердить вход через Telegram.") from None
    handle = user.get("username")
    return account_id, handle if isinstance(handle, str) and re.fullmatch(r"[A-Za-z0-9_]{1,32}", handle) else ""


def new_wallet_address():
    lowercase_and_digits = "abcdefghijkmnopqrstuvwxyz123456789"
    uppercase = "ABCDEFGHJKLMNPQRSTUVWXYZ"
    uppercase_positions = set(secrets.SystemRandom().sample(range(41), 10))
    suffix = "".join(
        secrets.choice(uppercase if index in uppercase_positions else lowercase_and_digits)
        for index in range(41)
    )
    return "PiC" + suffix


class Wallets:
    def __init__(self, path):
        self.path = path
        with closing(self.connect()) as db:
            db.executescript(SCHEMA)

    def connect(self):
        db = sqlite3.connect(self.path, timeout=5)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        return db

    def list(self, account_id):
        with closing(self.connect()) as db:
            return [dict(row) for row in db.execute(
                """SELECT username, w.address, COALESCE(l.label,'') AS label, COALESCE(l.emoji,'') AS emoji
                   FROM wallets w LEFT JOIN wallet_labels l ON w.address=l.address
                   WHERE w.telegram_id = ? ORDER BY slot""",
                (account_id,),
            )]

    def create(self, account_id, username, label="", emoji=""):
        if (not isinstance(label, str) or len(label) > 32 or
                re.search(r"[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ud800-\udfff]", label)):
            raise RequestError(400, "Название должно занимать одну строку до 32 символов.")
        label = label.strip()
        if not isinstance(emoji, str) or len(emoji) > 16 or (emoji and not WALLET_ICON.fullmatch(emoji)):
            raise RequestError(400, "Выбери один эмодзи.")
        if not isinstance(username, str) or not USERNAME.fullmatch(username):
            raise RequestError(400, "Введи 6–12 символов. Начни с латинской буквы. Можно добавить цифры и _.")
        if len(username) == 5 or username.lower() in RESERVED:
            raise RequestError(409, "Это имя зарезервировано. Выбери другое.")
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT 1 FROM sqlite_master WHERE name='admin_log'").fetchone():
                check_active(db, account_id)
            if db.execute("SELECT 1 FROM wallets WHERE username = ?", (username,)).fetchone():
                raise RequestError(409, "Это имя уже занято.")
            slot = db.execute(
                "SELECT COALESCE(MAX(slot), 0) + 1 FROM wallets WHERE telegram_id = ?",
                (account_id,),
            ).fetchone()[0]
            if slot > 3:
                raise RequestError(409, "У тебя уже три кошелька.")
            while True:
                address = new_wallet_address()
                result = db.execute(
                    "INSERT INTO wallets VALUES (?, ?, ?, ?) ON CONFLICT(address) DO NOTHING",
                    (account_id, slot, username, address),
                )
                if result.rowcount:
                    if label or emoji:
                        db.execute("INSERT INTO wallet_labels VALUES (?,?,?)", (address,label,emoji))
                    return {"username": username, "address": address, "label": label, "emoji": emoji}


def local_services(wallets, demo, owner):
    ledger = Ledger(wallets)
    with closing(wallets.connect()) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS external_attempts(
            id INTEGER PRIMARY KEY, address TEXT NOT NULL REFERENCES wallets(address),
            currency TEXT, amount TEXT, masked TEXT,
            created TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))""")
        db.execute("CREATE INDEX IF NOT EXISTS attempts_wallet ON external_attempts(address,id)")
        db.execute("""CREATE TABLE IF NOT EXISTS reviews(
            id INTEGER PRIMARY KEY, address TEXT NOT NULL REFERENCES wallets(address),
            kind TEXT NOT NULL, currency TEXT NOT NULL, amount TEXT NOT NULL,
            destination TEXT NOT NULL, state INTEGER NOT NULL DEFAULT 0,
            created TEXT DEFAULT CURRENT_TIMESTAMP, key TEXT NOT NULL, UNIQUE(address,key))""")
    pin.install(wallets)
    admin = Admin(wallets, None if demo else owner)
    return ledger, admin


def make_handler(wallets, token, demo=False, trial=False, support="", owner=None,
                 test_owner=None, account_api=None):
    assets = STATIC
    if account_api is None:
        ledger, admin = local_services(wallets, demo, owner)
    else:
        if wallets is not None or demo or trial or not owner or not token:
            raise ValueError("Invalid account service configuration")

    class Handler(BaseHTTPRequestHandler):
        broadcasts = None

        def mail_route(self, actor):
            import bot
            admin_only = self.path == "/api/admin/broadcasts"
            if admin_only and actor != owner:
                raise RequestError(403, "Доступ запрещён.")
            if not self.broadcasts:
                raise RequestError(503, "Рассылки не подключены.")
            body = self.read_json(32768) if self.command == "POST" else None
            try:
                fields = dict(parse_qsl(self.headers["X-Telegram-Init-Data"]))
                name = json.loads(fields["user"]).get("first_name","")
                result = self.broadcasts.endpoint(actor, admin_only, body, name)
            except ValueError as error:
                raise RequestError(400, str(error)) from None
            except bot.APIError:
                raise RequestError(502, "Не удалось отправить пробное сообщение. Откройте бота и нажмите /start.") from None
            return self.respond(200, result)
        def is_market_request(self):
            return self.command == "GET" and (self.path == "/api/prices" or self.path.startswith("/api/chart/"))

        def market_data(self):
            if self.command == "GET" and self.path == "/api/prices":
                import market
                return self.respond(200, market.usd_prices())
            if self.command == "GET" and self.path.startswith("/api/chart/"):
                import market
                key = tuple(self.path.split("/")[3:])
                if key not in market.locks:
                    raise RequestError(404, "Пара не поддерживается.")
                points = market.chart(*key)
                if not points:
                    raise RequestError(503, "Свежие данные Kraken временно недоступны.")
                return self.respond(200, {"points": points})

        def log_message(self, format, *args):
            pass

        def respond(self, status, payload, content_type="application/json; charset=utf-8"):
            if not isinstance(payload, bytes):
                payload = json.dumps(payload, ensure_ascii=False).encode()
            self.send_response(status)
            if (self.path in STATIC and content_type.startswith("text/") and
                    "gzip" in self.headers.get("Accept-Encoding", "")):
                import gzip
                payload = gzip.compress(payload, compresslevel=6)
                self.send_header("Content-Encoding", "gzip")
                self.send_header("Vary", "Accept-Encoding")
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "private, max-age=3600" if self.path in STATIC and self.path != "/" else "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy",
                             "default-src 'self'; script-src 'self' https://telegram.org; "
                             "base-uri 'none'; form-action 'none'; object-src 'none'")
            self.end_headers()
            self.wfile.write(payload)

        def do_GET(self):
            self.dispatch()

        def do_POST(self):
            self.dispatch()

        def dispatch(self):
            try:
                self.route()
            except (RequestError, LedgerError, ServiceError) as error:
                payload = {"error": str(error)}
                if getattr(error, "code", None):
                    payload["code"] = error.code
                self.respond(error.status, payload)
            except sqlite3.Error:
                logging.debug("Database operation failed", exc_info=True)
                self.respond(503, {"error": "Кошелёк временно недоступен. Попробуй ещё раз."})

        def route(self):
            # Reject cross-origin writes, including attempts against localhost demo mode.
            origin = self.headers.get("Origin")
            if self.command == "POST" and origin and origin not in (
                "http://" + self.headers.get("Host", ""), "https://" + self.headers.get("Host", "")
            ):
                raise RequestError(403, "Источник запроса не разрешён.")
            if demo and self.headers.get("Host") != f"127.0.0.1:{self.server.server_port}":
                raise RequestError(403, "Тестовая версия доступна только по локальному адресу.")
            asset = self.path.partition("?")[0]
            if self.command == "GET" and asset in assets:
                self.path = asset
                filename, mime = assets[asset]
                return self.respond(200, (ROOT / filename).read_bytes(), mime)
            if account_api is not None:
                actor = telegram_id(self.headers.get("X-Telegram-Init-Data"), token)
                if self.path in ("/api/admin/broadcasts", "/api/subscriptions"):
                    return self.mail_route(actor)
                if self.command == "GET" and self.path == "/api/mode":
                    return self.respond(200, {"production": True, "admin": actor == owner,
                                              "support_url": f"https://t.me/{support}" if support else ""})
                if self.is_market_request():
                    return self.market_data()
                if self.command == "GET" and self.path == "/api/account":
                    started = time.monotonic()
                    account = account_api.overview(actor)
                    if actor == owner:
                        account["diagnostics"] = {"overview_ms": round((time.monotonic() - started) * 1000)}
                    return self.respond(200, account)
                if self.command == "POST" and self.path == "/api/withdrawals":
                    key = self.headers.get("Idempotency-Key")
                    return self.respond(200, account_api.create(actor, self.read_json(), key))
                match = re.fullmatch(r"/api/withdrawals/([A-Za-z0-9_-]{1,100})", self.path)
                if self.command == "GET" and match:
                    return self.respond(200, account_api.status(actor, match[1]))
                raise RequestError(404, "Раздел не найден.")
            if self.command == "GET" and self.path == "/api/mode":
                mode = {"demo": demo, "trial": trial}
                if support:
                    mode["support_url"] = f"https://t.me/{support}"
                return self.respond(200, mode)
            actor = 1 if demo else None
            if self.path.startswith("/api/") and not demo:
                actor, handle = verified_profile(self.headers.get("X-Telegram-Init-Data"), token)
                if test_owner is not None and actor != test_owner:
                    raise RequestError(403, "Закрытое тестирование")
                if self.path == "/api/pin" and self.command == "GET":
                    return self.respond(200, {"configured": pin.configured(wallets, actor)})
                if self.path == "/api/pin" and self.command == "POST":
                    session = pin.authorize(wallets, actor, self.read_json())
                    with closing(wallets.connect()) as db, db:
                        db.execute("""INSERT INTO telegram_profiles VALUES(?,?)
                            ON CONFLICT(telegram_id) DO UPDATE SET handle=excluded.handle""", (actor, handle))
                    return self.respond(200, session)
                pin.require(wallets, actor, self.headers.get("X-Wallet-Session"))
            if not demo and self.path in ("/api/admin/broadcasts", "/api/subscriptions"):
                return self.mail_route(actor)
            if self.is_market_request():
                return self.market_data()
            overview = re.fullmatch(r"/api/wallets/([A-Za-z0-9_]+)/overview", self.path)
            if self.path == "/api/access" or self.path.startswith("/api/admin/"):
                if self.path == "/api/access":
                    return self.respond(200, {"admin": admin.allowed(actor)})
                admin.authorize(actor)
                if self.path == "/api/admin/reviews":
                    with closing(wallets.connect()) as db, db:
                        if self.command == "POST":
                            body = self.read_json()
                            i, state = body.get("id"), body.get("state")
                            if type(i) != int or not 0 < i < 2**63 or type(state) != int or state not in (0,1):
                                raise RequestError(400, "Проверь заявку.")
                            target = 3 if body.get("reject") is True else state+1
                            db.execute("BEGIN IMMEDIATE")
                            if not db.execute("UPDATE reviews SET state=? WHERE id=? AND state=?", (target,i,state)).rowcount:
                                raise RequestError(409, "Статус изменился. Обнови список.")
                            db.commit()
                        return self.respond(200, [dict(r) for r in db.execute(
                            "SELECT reviews.*, username, telegram_id FROM reviews JOIN wallets USING(address) ORDER BY state>=2, id DESC")])
                if self.command == "POST" and self.path == "/api/admin/journal":
                    return self.respond(200, admin.journal(actor, self.read_json()))
                if self.command == "GET" and self.path == "/api/admin/wallets":
                    return self.respond(200, admin.dashboard(actor))
                detail = re.fullmatch(r"/api/admin/wallets/([A-Za-z0-9_]+)", self.path)
                if self.command == "GET" and detail:
                    return self.respond(200, admin.details(actor, detail[1]))
                if self.command == "POST" and self.path == "/api/admin/actions":
                    return self.respond(200, admin.apply(actor, self.read_json()))
                raise RequestError(404, "Раздел не найден.")
            if self.path == "/api/share" and self.command == "POST" and not demo:
                from bot import Telegram, APIError
                address = self.read_json().get("address")
                wallet = next((w for w in wallets.list(actor) if w["address"] == address), None)
                if not wallet:
                    raise RequestError(404, "Кошелёк не найден.")
                from html import escape
                message = (f"RunoWallet\n<code>@{escape(wallet['username'])}</code>\n"
                           f"<code>{escape(address)}</code>")
                try:
                    result = Telegram(token).call("savePreparedInlineMessage", {
                        "user_id": actor, "allow_user_chats": True, "allow_group_chats": True,
                        "allow_channel_chats": True, "allow_bot_chats": True,
                        "result": {"type": "article", "id": secrets.token_hex(12),
                                   "title": "RunoWallet", "input_message_content": {
                                       "message_text": message, "parse_mode": "HTML"}}
                    })
                except APIError:
                    raise RequestError(503, "Telegram")
                return self.respond(200, {"id": result["id"]})
            if self.path == "/api/reviews" and self.command == "POST":
                from ledger import owned_wallet, amount_units, balance_units, REQUEST_ID
                body = self.read_json()
                address, kind, currency, amount, dest, key = [body.get(k) for k in
                    ("source","kind","currency","amount","destination","key")]
                if not all(isinstance(v,str) for v in (address,kind,currency,amount,dest,key)):
                    raise RequestError(400, "Проверь заявку.")
                if not REQUEST_ID.fullmatch(key) or currency not in PRECISION or not (
                    kind == "external" and re.fullmatch(r"[A-Za-z0-9:_-]{13,128}",dest)
                    and not dest.startswith(("PiC","PCW_")) or
                    kind == "stars" and re.fullmatch(r"@[A-Za-z][A-Za-z0-9_]{4,31}",dest)
                    and re.fullmatch("[1-9][0-9]{0,6}",amount) or
                    kind in ("card","sbp") and re.fullmatch(r"[0-9]{1,12}(?:[.][0-9]{1,2})?",amount)
                    and dest in (("UA","BY","EU") if kind=="card" else ("Сбер","Т-Банк","ВТБ","Альфа-Банк","Другой"))):
                    raise RequestError(400, "Проверь заявку.")
                if kind=="stars":
                    if int(amount)%50:
                        raise RequestError(400,"Количество Stars должно быть кратно 50.")
                    from fractions import Fraction
                    rate = Fraction(1)
                    if currency!="RUB":
                        import market
                        prices=market.usd_prices()
                        if any(k not in prices or time.time()-prices[k]["time"]>120 for k in (currency,"RUB")):
                            raise RequestError(503,"Нет свежего курса. Попробуй позже.")
                        rate=Fraction(prices[currency]["price"])/Fraction(prices["RUB"]["price"])
                    required=Fraction(int(amount)*13,10)*10**PRECISION[currency]/rate
                else:
                    required=amount_units(currency,amount)
                with closing(wallets.connect()) as db, db:
                    db.execute("BEGIN IMMEDIATE")
                    owned_wallet(db,actor,address)
                    check_active(db,actor)
                    prior = db.execute("SELECT * FROM reviews WHERE address=? AND key=?",(address,key)).fetchone()
                    if prior:
                        if any(prior[k] != body[k] for k in ("kind","currency","amount","destination")):
                            raise RequestError(409, "Номер заявки уже использован.")
                        review_id = prior["id"]
                    else:
                        if required>balance_units(db,address)[currency]:
                            raise RequestError(409,"Недостаточно средств.")
                        if db.execute("SELECT count(*) FROM reviews WHERE address=? AND state<2",(address,)).fetchone()[0]>=5:
                            raise RequestError(409,"Уже есть пять открытых заявок.")
                        created = db.execute("INSERT INTO reviews(address,kind,currency,amount,destination,key,created) VALUES(?,?,?,?,?,?,strftime('%Y-%m-%d %H:%M:%f','now'))",
                                   (address,kind,currency,amount,dest,key))
                        review_id = created.lastrowid
                return self.respond(200, {"ok":True, "id":review_id})
            if self.command == "POST" and self.path in ("/api/swap", "/api/swap/preview"):
                payload = self.read_json()
                return self.respond(200, ledger.swap(actor, payload, self.path == "/api/swap"))
            if self.path not in {"/api/wallets", "/api/transfers", "/api/transfers/preview"} and not overview:
                raise RequestError(404, "Страница не найдена.")
            account_id = actor
            if self.command == "GET" and overview:
                result = ledger.overview(account_id, overview[1])
                with closing(wallets.connect()) as db:
                    result["attempts"] = [dict(r) for r in db.execute(
                        "SELECT currency,amount,masked,created FROM external_attempts WHERE address=? ORDER BY id DESC LIMIT 50",(overview[1],))]
                    result["reviews"] = [dict(r) for r in db.execute(
                        "SELECT id,kind,currency,amount,destination,created,state FROM reviews WHERE address=? ORDER BY id DESC LIMIT 50",(overview[1],))]
                for item in result["history"]:
                    item.pop("id", None)
                return self.respond(200, result)
            if self.command == "GET" and self.path == "/api/wallets":
                return self.respond(200, wallets.list(account_id))
            if self.command != "POST" or overview:
                raise RequestError(405, "Запрос этого типа не поддерживается.")
            body = self.read_json()
            if self.path == "/api/transfers/preview":
                from ledger import ExternalRecipient
                try:
                    preview = ledger.preview(account_id, body.get("source"), body.get("recipient"),
                                             body.get("currency"), body.get("amount"))
                except ExternalRecipient:
                    if not trial and not demo:
                        raise
                    dest = body["recipient"].strip()
                    with closing(wallets.connect()) as db, db:
                        db.execute("INSERT INTO external_attempts(address,currency,amount,masked) VALUES(?,?,?,?)",
                                   (body["source"],body["currency"],body["amount"],dest[:4]+"…"+dest[-4:]))
                        db.execute("""DELETE FROM external_attempts WHERE address=? AND id NOT IN
                            (SELECT id FROM external_attempts WHERE address=? ORDER BY id DESC LIMIT 50)""",
                            (body["source"],body["source"]))
                    raise
                return self.respond(200, preview)
            if self.path == "/api/transfers":
                operation = ledger.transfer(
                    account_id, body.get("source"), body.get("recipient"),
                    body.get("currency"), body.get("amount"), body.get("request_id"),
                )
                operation.pop("id", None)
                return self.respond(200, operation)
            self.respond(HTTPStatus.CREATED, wallets.create(
                account_id, body.get("username"), body.get("label",""), body.get("emoji","")))

        def read_json(self, limit=2048):
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= limit or self.headers.get_content_type() != "application/json":
                    raise ValueError
                body = json.loads(self.rfile.read(length))
                if not isinstance(body, dict):
                    raise ValueError
            except ValueError:
                raise RequestError(400, "Не удалось прочитать запрос.") from None
            return body


    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--trial', action='store_true', help='Тестовая версия с авторизацией Telegram')
    mode.add_argument("--demo", action="store_true", help="Локальный режим с отдельной тестовой базой")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument('--open-browser', action='store_true')
    options = parser.parse_args()
    token = ""
    support = ""
    owner = None
    if not options.demo:
        if CONFIG.exists():
            config = json.loads(CONFIG.read_text(encoding="utf-8"))
            token = config.get("token", "")
            owner = config.get("admin_id")
            candidate = config.get("support_username", "")
            if isinstance(candidate, str) and re.fullmatch(r"[A-Za-z0-9_]{5,32}", candidate):
                support = candidate
        if not token:
            parser.error("Сначала сохрани токен через SETTINGS.bat.")
    db_name = "picco.sqlite3"
    if options.demo:
        db_name = "picco-demo.sqlite3"
    elif options.trial:
        db_name = "picco-trial.sqlite3"
    db = ROOT / db_name
    handler = make_handler(Wallets(db), token, options.demo, options.trial, support, owner)
    with ThreadingHTTPServer(("127.0.0.1", options.port), handler) as server:
        url = f'http://127.0.0.1:{server.server_port}'
        print(f'RunoWallet: {url}', flush=True)
        if options.open_browser:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()

