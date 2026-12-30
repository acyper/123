"""Production ledger integration with disposable storage and signed Telegram fixtures."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from uuid import uuid4

from host import build_service
from test_wallet_api import signature


class LiveLedger(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.env = dict(APP_ENV="production", ADMIN_TG_ID="123", DOMAIN="app.example",
                        BOT_TOKEN="fixture", DATA_DIR=temp.name, API_TOKEN="ignored")
        self.sessions = {}
        self.start()
        self.addCleanup(self.stop)
        self.addresses = {}
        for actor in (123, 456, 789):
            self.login(actor, "setup")
            self.addresses[actor] = self.call(actor, "/wallets", {"username": f"User_{actor}"}, 201)["address"]

    def start(self):
        cfg, handler, wallets = build_service(self.env)
        self.assertIsNone(cfg["test_owner"])
        self.assertIsNone(cfg["account_api"])
        self.assertEqual(wallets.path, Path(self.env["DATA_DIR"]) / "runo-live.sqlite3")
        self.assertFalse(wallets.path.with_name("runo-test.sqlite3").exists())
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.thread = Thread(target=self.server.serve_forever)
        self.thread.start()

    def stop(self):
        self.server.shutdown()
        self.thread.join()
        self.server.server_close()

    def call(self, actor, path, body=None, expected=200):
        with closing(HTTPConnection("127.0.0.1", self.server.server_port, timeout=8)) as conn:
            headers = {"X-Telegram-Init-Data": signature(actor), "Content-Type": "application/json",
                       "X-Wallet-Session": self.sessions.get(actor, "")}
            conn.request("GET" if body is None else "POST", "/api"+path,
                         None if body is None else json.dumps(body), headers)
            res = conn.getresponse()
            result = json.loads(res.read())
            if expected is not None:
                self.assertEqual(res.status, expected, result)
                return result
            return res.status

    def login(self, actor, mode):
        self.sessions[actor] = self.call(actor, "/pin", dict(mode=mode, pin="4829"))["session"]

    def overview(self, actor):
        return self.call(actor, "/wallets/"+self.addresses[actor]+"/overview")

    def test_owner_transfer_review_and_restart(self):
        owner, user = 123, 456
        addr = self.addresses[user]
        self.assertFalse(self.call(user, "/mode")["trial"])
        self.assertFalse(self.call(user, "/access")["admin"])
        self.assertTrue(self.call(owner, "/access")["admin"])
        self.assertEqual(self.overview(user)["balances"]["USDT"], "0")
        credit = dict(action="credit", address=addr, currency="USDT", amount="25",
                      reason="Receipt 42", request_id=uuid4().hex)
        self.call(user, "/admin/actions", credit, 403)
        self.call(user, "/admin/journal", {"all_wallets": True}, 403)
        self.call(user, "/admin/reviews", expected=403)
        self.call(owner, "/admin/actions", credit)
        self.call(owner, "/admin/actions", credit)
        self.call(owner, "/admin/actions", dict(credit, amount="30"), 409)
        transfer = dict(source=addr, recipient="@User_789", currency="USDT",
                        amount="10", request_id=uuid4().hex)
        self.call(789, "/transfers", transfer, 404)
        self.call(user, "/transfers", transfer)
        self.call(user, "/transfers", transfer)
        self.call(user, "/transfers", dict(transfer, request_id=uuid4().hex, amount="16"), 409)
        review = dict(source=addr, kind="external", currency="USDT", amount="3",
                      destination="ExternalAddress123456", key=uuid4().hex)
        rid = self.call(user, "/reviews", review)["id"]
        self.assertEqual(self.call(user, "/reviews", review)["id"], rid)
        self.call(user, "/reviews", dict(review, amount="1"), 409)
        self.call(user, "/reviews", dict(review, amount="19", key=uuid4().hex), 409)
        self.call(owner, "/admin/reviews", dict(id=rid, state=0))
        self.call(owner, "/admin/reviews", dict(id=rid, state=1, reject=True))
        self.call(owner, "/admin/reviews", dict(id=rid, state=1), 409)
        self.assertEqual(self.overview(user)["balances"]["USDT"], "15")
        self.call(owner, "/admin/actions", dict(credit, action="debit", amount="2", request_id=uuid4().hex))
        self.stop()
        self.start()
        self.login(user, "unlock")
        result = self.overview(user)
        self.assertEqual(result["balances"]["USDT"], "13")
        self.assertEqual(self.overview(789)["balances"]["USDT"], "10")
        self.assertEqual([r["state"] for r in result["reviews"]], [3])
        self.assertEqual(len(self.call(owner, "/admin/journal", {"all_wallets":True})["items"]), 3)

    def test_competing_transfers(self):
        addr = self.addresses[456]
        self.call(123, "/admin/actions", dict(action="credit", address=addr, currency="USDT",
                  amount="10", reason="Receipt", request_id=uuid4().hex))
        def send(recipient):
            return self.call(456, "/transfers", dict(source=addr, recipient=recipient, currency="USDT",
                             amount="8", request_id=uuid4().hex), None)
        with ThreadPoolExecutor(2) as pool:
            self.assertEqual(sorted(pool.map(send, ["@User_123","@User_789"])), [200,409])
        self.assertEqual(self.overview(456)["balances"]["USDT"], "2")
