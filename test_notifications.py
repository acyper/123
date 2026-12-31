import time
import unittest
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch
from uuid import uuid4

import bot
import notifications
from admin import Admin
from ledger import Ledger, LedgerError
from miniapp import Wallets


class NotificationTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.wallets = Wallets(Path(tmp.name) / "wallet.sqlite3")
        self.ledger = Ledger(self.wallets)
        self.admin = Admin(self.wallets, 123)
        self.one = self.wallets.create(123, "Alice_1")["address"]
        self.two = self.wallets.create(123, "Alice_2")["address"]
        self.bob = self.wallets.create(456, "Bob_22")["address"]
        for code in ("GRAM", "USDT"):
            self.adjust("credit", code)
        notifications.install(self.wallets)
        self.api = Mock()
        prices = patch("notifications.usd_prices", return_value={})
        self.prices = prices.start()
        self.addCleanup(prices.stop)

    def adjust(self, action, code, **extra):
        self.admin.apply(123, dict(request_id=uuid4().hex, action=action, address=self.one,
                                   reason="Private admin note", amount="10", currency=code, **extra))

    def drain(self):
        self.api.reset_mock()
        for _ in range(10):
            if not notifications.deliver_one(self.wallets, self.api, "https://example.org/"):
                return [call.args[1] for call in self.api.call.call_args_list]
        self.fail("queue did not drain")

    def retry_now(self):
        with closing(self.wallets.connect()) as db, db:
            db.execute("UPDATE notification_queue SET due=0")

    def test_receipt_precision(self):
        for value, expected in [(0,"0"), (1,"&lt; 0,01"), (9999,"&lt; 0,01"),
                                (10000,"0,01"), (1235000,"1,24"), (9999999,"10")]:
            self.assertEqual(notifications.display_units("USDT",value), expected)

    def test_exact_threshold_and_replay(self):
        self.assertEqual(self.drain(), [])
        self.ledger.transfer(123, self.one, self.bob, "GRAM", "0.099999999", uuid4().hex)
        self.assertEqual(self.drain(), [])
        key = uuid4().hex
        for _ in range(2):
            self.ledger.transfer(123, self.one, self.bob, "GRAM", "0.1", key)
        notifications.install(self.wallets)
        messages = {m["chat_id"]: m for m in self.drain()}
        self.assertEqual(set(messages), {123, 456})
        for chat, text in [(123, "−0,1"), (456, "+0,1")]:
            message = messages[chat]
            status = "Отправлено" if chat == 123 else "Получено"
            self.assertEqual(message["text"].splitlines()[0], f"<b>{status}</b>")
            self.assertNotIn("@Alice_1", message["text"])
            self.assertNotIn("№", message["text"])
            for expected in [text, "GRAM (TON)", "@Bob_22", "МСК"]:
                self.assertIn(expected, message["text"])
            self.assertNotIn("reply_markup", message)
            self.assertNotIn("example.org", str(message))
        self.assertEqual(self.drain(), [])
        self.prices.assert_not_called()

    def test_failed_or_rolled_back_operation_is_silent(self):
        with self.assertRaises(LedgerError):
            self.ledger.transfer(123, self.one, self.bob, "GRAM", "11", uuid4().hex)
        with closing(self.wallets.connect()) as db:
            db.execute("INSERT INTO ledger(recipient,currency,units) VALUES(?, 'GRAM','1000000000')",
                       (self.one,))
            db.rollback()
        self.assertEqual(self.drain(), [])

    def test_same_chat_and_admin_operations(self):
        op = self.ledger.transfer(123, self.one, self.two, "GRAM", "1", uuid4().hex)
        message, = self.drain()
        self.assertIn("между своими", message["text"])
        self.adjust("reverse", "GRAM", entry=op["id"])
        self.adjust("debit", "GRAM")
        self.adjust("credit", "GRAM")
        for message, text in zip(self.drain(), ["Отмена", "Списание", "Начисление"], strict=True):
            self.assertIn(text, message["text"])
            self.assertNotIn("Private admin note", message["text"])
            self.assertEqual(message["chat_id"], 123)

    def test_swap_is_one_receipt(self):
        with patch("market.usd_prices", return_value={
            "GRAM": {"price": "2", "time": 9999999999},
            "RUB": {"price": "0.01", "time": 9999999999},
        }):
            body = {"source": self.one, "currency": "GRAM", "target": "RUB",
                    "amount": "1", "request_id": uuid4().hex}
            quote = self.ledger.swap(123, body)
            body["receive"] = quote["receive"]
            self.ledger.swap(123, body, True)
        messages = self.drain()
        self.assertEqual(len(messages), 1)
        self.assertIn("Обмен валют", messages[0]["text"])
        self.assertIn("−1 GRAM", messages[0]["text"])
        self.assertIn("+199 RUB", messages[0]["text"])
        self.assertNotIn("администратор", messages[0]["text"])
        self.assertEqual(self.drain(), [])

    def test_exchange_rate_retry_and_frozen_threshold(self):
        for amount in ("0.199999", "0.2"):
            self.ledger.transfer(123, self.one, self.bob, "USDT", amount, uuid4().hex)
        self.assertEqual(self.drain(), [])
        self.prices.return_value = {"USDT": dict(price="1", time=time.time()),
                                    "GRAM": dict(price="2", time=time.time()-121)}
        self.retry_now()
        self.assertEqual(self.drain(), [])
        self.prices.return_value["GRAM"]["time"] = time.time()
        self.retry_now()
        self.api.call.side_effect = [bot.APIError(429, "slow", 60), True]
        attempts = self.drain()
        self.assertEqual(len(attempts), 2)
        self.assertTrue(all("0,2 USDT" in m["text"] for m in attempts))
        self.prices.return_value = {}
        self.api.call.side_effect = None
        self.retry_now()
        self.assertEqual(self.drain(), attempts[:1])

    def test_blocked_chat_does_not_prevent_other_delivery(self):
        self.ledger.transfer(123, self.one, self.bob, "GRAM", "1", uuid4().hex)
        self.api.call.side_effect = [bot.APIError(403, "blocked"), True]
        self.assertEqual(len(self.drain()), 2)
        self.retry_now()
        self.assertEqual(self.drain(), [])

    def test_receipt_only_uses_telegram_link(self):
        self.ledger.transfer(123, self.one, self.two, "GRAM", "1", uuid4().hex)
        notifications.deliver_one(self.wallets, self.api, bot.APP_LINK)
        button = self.api.call.call_args.args[1]["reply_markup"]["inline_keyboard"][0][0]
        self.assertEqual(button["url"], "https://t.me/RunoApp?startapp")
        self.assertEqual(button["text"], "Открыть RunoWallet")
        self.assertNotIn("web_app", button)

    def test_exact_equivalents_across_all_assets(self):
        from ledger import PRECISION
        self.prices.return_value = {
            code: dict(price="2" if code == "GRAM" else "1", time=time.time())
            for code in PRECISION
        }
        for code, digits in PRECISION.items():
            with self.subTest(code=code):
                threshold = (1 if code == "GRAM" else 2) * 10 ** (digits - 1)
                self.assertTrue(notifications.qualifies(code, threshold))
                self.assertFalse(notifications.qualifies(code, threshold - 1))
