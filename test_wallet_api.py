from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import hashlib
import hmac
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import time
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlencode
from uuid import uuid4

import bot
from host import build_service
from wallet_api import ServiceError, configured_api

ENV = dict(APP_ENV="production", RUNO_ACCOUNT_SOURCE="https", ADMIN_ID="123", DOMAIN="app.example",
           API_BASE_URL="https://api.internal.example", BOT_TOKEN="fixture", API_TOKEN="fixture-api")
BALANCE = dict(user_id=123, currency="USDT", available="150.00", locked="20.00", status="active")
STAMP = "2026-12-30T12:00:00Z"
TX = dict(id="tx_1", type="deposit", amount="100.00", status="confirmed", created_at=STAMP)
RECEIPT = dict(withdrawal_id="wd_10001", status="processing", updated_at=STAMP)


def fixture_address():
    data = b"\x41" + hashlib.sha256(b"fixture only").digest()[:20]
    n = int.from_bytes(data + hashlib.sha256(hashlib.sha256(data).digest()).digest()[:4], "big")
    text = ""
    while n:
        n, i = divmod(n, 58)
        text = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"[i] + text
    return text


DRAFT = dict(method="usdt_trc20", currency="USDT", amount="50.00", requisites=fixture_address())


def signature(actor, age=0):
    data = {"auth_date": str(int(time.time()) - age), "user": json.dumps({"id": actor})}
    check = "\n".join(f"{k}={v}" for k, v in data.items())
    key = hmac.digest(b"WebAppData", b"fixture", hashlib.sha256)
    data["hash"] = hmac.digest(key, check.encode(), hashlib.sha256).hex()
    return urlencode(data)


def response(data, status=200):
    r = Mock(status=status)
    r.read.return_value = json.dumps(data).encode()
    return r


class AccountTests(unittest.TestCase):
    def setUp(self):
        self.api = configured_api(ENV)

    def test_isolation(self):
        with patch("sqlite3.connect", side_effect=AssertionError), patch("pin.install") as install:
            cfg, _, db = build_service(ENV)
            self.assertIsNone(db)
            self.assertNotIn(ENV["API_TOKEN"], repr(cfg))
            install.assert_not_called()
        with self.assertRaises(ValueError):
            build_service(dict(ENV, APP_ENV="prod"))
        with TemporaryDirectory() as data:
            cfg, _, db = build_service(dict(DATA_DIR=data, BOT_TOKEN="fixture"))
            self.assertIsNone(cfg["account_api"])
            self.assertEqual(db.path, Path(data) / "runo-test.sqlite3")

    def test_single_admin_configuration(self):
        for settings, expected in (({"ADMIN_IDS": "456"}, 456),
                                   ({"ADMIN_TG_ID": "789", "ADMIN_IDS": "456"}, 789)):
            cfg, _, db = build_service(dict(ENV, **settings))
            self.assertEqual(cfg["admin_id"], expected)
            self.assertIsNone(cfg["test_owner"])
            self.assertIsNone(db)
        with self.assertRaises(ValueError):
            build_service(dict(ENV, ADMIN_IDS="123,456"))

    def test_host_injected_settings_do_not_activate_api(self):
        for settings in (dict(API_TOKEN="platform"), dict(API_BASE_URL="non-wallet"),
                         dict(API_TOKEN="platform", API_BASE_URL="non-wallet"),
                         dict(ENV, APP_ENV="development")):
            with self.subTest(keys=list(settings)), TemporaryDirectory() as data:
                env = dict(settings, DATA_DIR=data, BOT_TOKEN="fixture")
                with patch("wallet_api.WalletAPI") as client:
                    cfg, _, wallets = build_service(env)
                    client.assert_not_called()
                    self.assertIsNone(cfg["account_api"])
                    self.assertEqual(wallets.path, Path(data) / "runo-test.sqlite3")

    def test_overview(self):
        with patch.object(self.api, "_send", side_effect=[BALANCE, {"items": [TX]}]):
            row = self.api.overview(123)
            self.assertEqual(row["items"], [dict(TX, currency="USDT")])
            self.assertEqual(row["locked"], "20.00")
        for field in [dict(user_id=456), dict(available=-1), dict(locked="NaN"), dict(currency=[])]:
            with patch.object(self.api, "_send", return_value=dict(BALANCE, **field)):
                with self.assertRaises(ServiceError):
                    self.api.balance(123)
        for field in [dict(user_id=456), dict(currency="RUB"), dict(amount="1e9")]:
            with patch.object(self.api, "_send", side_effect=[BALANCE, {"items":[dict(TX, **field)]}]):
                with self.assertRaises(ServiceError):
                    self.api.overview(123)

    def test_withdrawal_statuses_and_owner(self):
        for state in ("pending", "processing", "paid", "rejected"):
            replies = [dict(RECEIPT, user_id=123, status=state)]
            with patch.object(self.api, "_send", side_effect=replies):
                self.assertEqual(self.api.status(123, "wd_10001")["status"], state)
        with patch.object(self.api, "_send", side_effect=[RECEIPT, BALANCE, dict(items=[])]):
            with self.assertRaises(ServiceError):
                self.api.status(123, "wd_10001")
        with patch.object(self.api, "_send", side_effect=[
                RECEIPT, BALANCE, dict(items=[dict(TX, type="withdrawal", withdrawal_id="wd_10001")])]):
            self.assertEqual(self.api.status(123, "wd_10001")["status"], "processing")
        for change in [dict(status="closed"), dict(withdrawal_id="wd_2"), dict(user_id=124)]:
            with patch.object(self.api, "_send", side_effect=[dict(RECEIPT, **change)]):
                with self.assertRaises(ServiceError):
                    self.api.status(123, "wd_10001")

    @patch("wallet_api.HTTPSConnection")
    def test_post_retry(self, connection):
        key = str(uuid4())
        conn = connection.return_value
        conn.getresponse.side_effect = [response(BALANCE), TimeoutError(), response(RECEIPT)]
        self.assertEqual(self.api.create(123, DRAFT, key)["status"], "processing")
        balance, first, retry = conn.request.call_args_list
        self.assertEqual(balance.args[1], "/v1/wallet/balance?user_id=123")
        self.assertEqual(first, retry)
        self.assertEqual(first.args[:2], ("POST", "/v1/withdrawals"))
        self.assertEqual(json.loads(first.args[2]), dict(DRAFT, user_id=123))
        self.assertEqual(first.args[3]["Idempotency-Key"], key)
        self.assertEqual(first.args[3]["Authorization"], "Bearer fixture-api")

    def test_invalid_requests_never_post(self):
        with patch.object(self.api, "_send", return_value=dict(BALANCE, user_id=456)) as send:
            for d in [dict(DRAFT, user_id=123),dict(DRAFT, requisites="bad"),dict(DRAFT, amount="0")]:
                with self.assertRaises(ServiceError):
                    self.api.create(123, d, str(uuid4()))
            with self.assertRaises(ServiceError):
                self.api.create(123, DRAFT, "invalid")
            send.assert_not_called()
            with self.assertRaises(ServiceError):
                self.api.create(123, DRAFT, str(uuid4()))
            send.assert_called_once()

    @patch("wallet_api.HTTPSConnection")
    def test_no_redirect_or_error_leak(self, connection):
        for code in (302, 401, 403, 404, 502):
            connection.return_value.getresponse.return_value = response({"message":"private"}, code)
            with self.assertRaises(ServiceError) as err:
                self.api.balance(123)
            self.assertNotIn("private", str(err.exception))

    def test_production_invalid_api_keeps_bot_running(self):
        for change in (dict(API_TOKEN=""), dict(API_BASE_URL=""), dict(API_TOKEN=" "),
                       dict(API_BASE_URL="http://example.org"), dict(API_BASE_URL="https://example.org:bad")):
            with self.subTest(change=change), self.assertLogs(level="WARNING") as logs:
                cfg, handler, wallets = build_service(dict(ENV, **change))
                self.assertIsNone(wallets)
                self.assertNotIn(ENV["API_TOKEN"], str(logs.output))
                tg = Mock()
                bot.handle(tg, {"message": {"chat": {"type": "private", "id": 456}, "text": "/start"}}, cfg)
                self.assertEqual(tg.call.call_args.args[1]["reply_markup"]["inline_keyboard"][0][0]["url"],
                                 bot.APP_LINK)
                with self.assertRaises(ServiceError) as error:
                    cfg["account_api"].overview(456)
                self.assertEqual(error.exception.status, 503)
        for change in (dict(APP_ENV="prod"), dict(ADMIN_ID=""), dict(DOMAIN="")):
            with self.assertRaises(ValueError):
                build_service(dict(ENV, **change))

    def test_production_ui_without_account_service(self):
        env = dict(ENV, ADMIN_TG_ID="123")
        del env["API_BASE_URL"], env["API_TOKEN"]
        cfg, handler, wallets = build_service(env)
        self.assertIsNone(wallets)
        tg = Mock()
        bot.handle(tg, {"message": {"chat": {"type": "private", "id": 456}, "text": "/start"}}, cfg)
        self.assertEqual(tg.call.call_args.args[0], "sendAnimation")
        with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            thread = Thread(target=server.serve_forever)
            thread.start()
            try:
                def get(path, auth=""):
                    conn = HTTPConnection("127.0.0.1", server.server_port, timeout=3)
                    try:
                        conn.request("GET", path, headers={"X-Telegram-Init-Data": auth})
                        response = conn.getresponse()
                        return response.status, response.read().decode()
                    finally:
                        conn.close()
                self.assertEqual(get("/api/mode")[0], 401)
                self.assertFalse(json.loads(get("/api/mode", signature(456))[1])["admin"])
                self.assertTrue(json.loads(get("/api/mode", signature(123))[1])["admin"])
                self.assertEqual(get("/api/admin/broadcasts")[0],401)
                self.assertEqual(get("/api/admin/broadcasts",signature(456))[0],403)
                self.assertEqual(get("/api/subscriptions")[0],401)
                for path in ("/broadcast.js", "/broadcast.css"):
                    self.assertEqual(get(path)[0],200)
                for path in ("/api/prices", "/api/chart/BTC/1"):
                    self.assertEqual(get(path)[0], 401)
                with patch("market.usd_prices", return_value={"BTC": {"price": "1"}}):
                    self.assertEqual(get("/api/prices", signature(456))[0], 200)
                with patch("market.chart", return_value=[[1, "2"], [2, "3"]]) as chart:
                    self.assertEqual(get("/api/chart/BTC/1", signature(456))[0], 200)
                    self.assertEqual(get("/api/chart/BTC/3", signature(456))[0], 404)
                    chart.assert_called_once_with("BTC", "1")
                ui = get("/")[1] + get("/account.js")[1]
                for screen in ("wallet", "exchange", "history", "services"):
                    self.assertIn(f'id="screen-{screen}"', ui)
                for asset in ("/app.js", "/account.js", "/preferences.js", "/wallet.css", "/account.css"):
                    self.assertEqual(get(asset)[0], 200)
                for label in ("Баланс", "Вывод", "Заявка на вывод принята. Вывод обрабатывает оператор"):
                    self.assertIn(label, ui)
                self.assertIn('id="balance-title"', ui)
                self.assertNotIn("Баланс · Админ", ui)
                for label in ("без реальных средств", "тест", "блокчейн", "режим кошелька"):
                    self.assertNotIn(label, ui.lower())
                self.assertEqual(get("/api/account")[0], 401)
                status, payload = get("/api/account", signature(456))
                self.assertEqual(status, 503)
                self.assertEqual(json.loads(payload), {"error": "Сервис временно недоступен"})
            finally:
                server.shutdown()
                thread.join()

    def test_production_routes(self):
        cfg, handler, _ = build_service(ENV)
        api = cfg["account_api"]
        with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            thread = Thread(target=server.serve_forever)
            thread.start()
            try:
                def get(path, auth):
                    conn = HTTPConnection("127.0.0.1", server.server_port, timeout=3)
                    try:
                        conn.request("GET", path, headers={"X-Telegram-Init-Data":auth})
                        res = conn.getresponse()
                        return res.status, res.read()
                    finally:
                        conn.close()
                with patch.object(api, "_send", side_effect=[BALANCE,dict(items=[TX])]) as send:
                    self.assertEqual(get("/api/account", "")[0], 401)
                    self.assertEqual(get("/api/account", signature(123,4000))[0], 401)
                    for path in ("/api/pin", "/api/admin/wallets", "/api/wallets"):
                        self.assertEqual(get(path, signature(123))[0], 404)
                    send.assert_not_called()
                    status, payload = get("/api/account", signature(123))
                    self.assertEqual(status, 200)
                    self.assertNotIn(b"fixture-api", payload)
                    self.assertEqual(json.loads(payload)["available"], "150.00")
                    self.assertGreaterEqual(json.loads(payload)["diagnostics"]["overview_ms"], 0)
                self.assertIsNone(cfg["test_owner"])
                with patch.object(api, "_send", side_effect=[dict(BALANCE, user_id=456), dict(items=[])]) as send:
                    status, payload = get("/api/account", signature(456))
                    self.assertEqual(status, 200)
                    self.assertNotIn("diagnostics", json.loads(payload))
                    self.assertEqual([c.args[0] for c in send.call_args_list],
                                     ["/v1/wallet/balance?user_id=456", "/v1/wallet/transactions?user_id=456"])
                with patch.object(api, "_send", return_value=BALANCE):
                    self.assertEqual(get("/api/account", signature(456))[0], 403)
                with patch.object(api, "_send", side_effect=ServiceError(503)):
                    status, payload = get("/api/account", signature(456))
                    self.assertEqual(status, 503)
                    self.assertEqual(json.loads(payload), {"error": "Сервис временно недоступен"})
                tg = Mock()
                with patch.object(api, "_send", return_value=BALANCE):
                    bot.handle(tg, {"message":{"chat":{"type":"private","id":123},"text":"/balance"}}, cfg)
                    self.assertIn("150.00 USDT", tg.call.call_args.args[1]["text"])
            finally:
                server.shutdown()
                thread.join()
