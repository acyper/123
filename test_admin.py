import unittest
from tempfile import TemporaryDirectory
from pathlib import Path
from uuid import uuid4

from admin import Admin
from ledger import Ledger, LedgerError
from miniapp import Wallets


class AdminTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.wallets = Wallets(Path(tmp.name) / "test.sqlite3")
        self.ledger = Ledger(self.wallets)
        self.admin = Admin(self.wallets, 123)
        self.first = self.wallets.create(123, "Alice_1")["address"]
        self.second = self.wallets.create(123, "Alice_2")["address"]
        self.other = self.wallets.create(456, "Bob_22")["address"]

    def payload(self, kind, address, **extra):
        return dict(action=kind, address=address, reason="test", request_id=uuid4().hex,
                    currency="USDT", amount="10", **extra)

    def test_journal(self):
        with self.assertRaises(LedgerError):
            self.admin.journal(456, {})
        self.admin.apply(123, self.payload("credit", self.other))
        self.admin.apply(123, self.payload("credit", self.first))
        entry = self.ledger.transfer(123, self.first, self.second, "USDT", "1.25", uuid4().hex)
        self.assertEqual(len(self.admin.journal(123, {})["items"]), 2)
        self.assertEqual(self.admin.dashboard(123)["totals"], {"USDT":"10"})
        self.admin.apply(123, self.payload("reverse", self.first, entry=entry["id"]))
        row, = self.admin.journal(123, {"id":entry["id"], "query":"alice_2", "kind":"transfer"})["items"]
        self.assertEqual(row["balances"], {"source":["10","8.75"], "recipient":["0","1.25"]})
        self.assertEqual(self.admin.journal(123, {"id":1})["items"], [])
        self.assertEqual(self.admin.journal(123, {"currency":"BTC"})["items"], [])
        for _ in range(31):
            self.admin.apply(123, self.payload("credit", self.first))
        page = self.admin.journal(123, {})
        older = self.admin.journal(123, {"before":page["next"]})
        self.assertEqual([r["id"] for r in page["items"]+older["items"]], list(range(35,1,-1)))

    def test_owner_only(self):
        self.assertEqual(len(self.admin.dashboard(123)["wallets"]), 3)
        for address in (self.first, self.second):
            self.assertEqual(self.admin.details(123, address)["balances"], {})
        with self.assertRaises(LedgerError):
            self.admin.apply(456, self.payload("credit", self.other))
        with self.assertRaises(LedgerError):
            self.admin.dashboard(456)
        with self.assertRaises(LedgerError):
            self.admin.details(456, self.other)
        with self.assertRaises(LedgerError):
            Admin(self.wallets, None).dashboard(123)

    def test_credit_debit_retry_and_reversal(self):
        body = self.payload("credit", self.other)
        result = self.admin.apply(123, body)
        self.assertEqual(self.admin.apply(123, body), result)
        self.admin.apply(123, self.payload("debit", self.other))
        with self.assertRaises(LedgerError):
            self.admin.apply(123, self.payload("reverse", self.other, entry=1))
        self.admin.apply(123, self.payload("reverse", self.other, entry=2))
        with self.assertRaises(LedgerError):
            self.admin.apply(123, self.payload("reverse", self.other, entry=2))
        self.assertEqual(self.ledger.overview(456, self.other)["balances"]["USDT"], "10")
        self.assertEqual(len(self.admin.details(123, self.other)["audit"]), 3)

    def test_transfer_reversal_and_block(self):
        self.admin.apply(123, self.payload("credit", self.other))
        entry = self.ledger.transfer(456, self.other, self.first, "USDT", "3", uuid4().hex)
        self.admin.apply(123, self.payload("reverse", self.first, entry=entry["id"]))
        self.assertEqual(self.ledger.overview(456, self.other)["balances"]["USDT"], "10")
        self.admin.apply(123, self.payload("block", self.other))
        with self.assertRaises(LedgerError):
            self.wallets.create(456, "Bob_23")
        with self.assertRaises(LedgerError):
            self.ledger.transfer(456, self.other, self.first, "USDT", "1", uuid4().hex)
        self.admin.apply(123, self.payload("unblock", self.other))
        self.ledger.transfer(456, self.other, self.first, "USDT", "1", uuid4().hex)
