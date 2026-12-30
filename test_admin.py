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

    def test_first_receipt_across_wallets_is_audited_once(self):
        extra = self.wallets.create(456, "Bob_22_2")["address"]
        self.admin.apply(123, self.payload("credit", self.first))
        key = uuid4().hex
        args = (123, self.first, self.other, "USDT", "3", key)
        entry = self.ledger.transfer(*args)
        self.assertEqual(self.ledger.transfer(*args), entry)
        self.ledger.transfer(456, self.other, extra, "USDT", "1", uuid4().hex)
        self.admin.apply(123, self.payload("credit", extra))
        pending = [w["address"] for w in self.admin.dashboard(123)["wallets"]
                   if w["telegram_id"] == 456 and w["pending_receipt"]]
        self.assertEqual(pending, [self.other])
        first = self.admin.details(123, self.other)["first_receipt"]
        self.assertEqual(first["from"], "Alice_1")
        self.assertIsNone(self.admin.details(123, extra)["first_receipt"])
        self.assertNotIn("receipt_review", self.ledger.overview(123, self.first)["history"][0])
        before = self.ledger.overview(456, self.other)
        self.assertEqual(before["history"][-1]["receipt_review"], "pending")
        payload = self.payload("check_receipt", self.other, entry=entry["id"])
        for actor, body in [(456, payload), (123, dict(payload, address=extra)),
                            (123, dict(payload, entry=True)), (123, dict(payload, reason=" "))]:
            with self.assertRaises(LedgerError):
                self.admin.apply(actor, body)
        result = self.admin.apply(123, payload)
        self.assertEqual(result, self.admin.apply(123, payload))
        with self.assertRaises(LedgerError):
            self.admin.apply(123, dict(payload, request_id=uuid4().hex))
        before["history"][-1]["receipt_review"] = "checked"
        self.assertEqual(Ledger(self.wallets).overview(456, self.other), before)
        details = self.admin.details(123, self.other)
        self.assertTrue(details["first_receipt"]["checked_at"])
        self.assertEqual(details["audit"][0]["action"], "check_receipt")
        self.assertFalse(any(w["pending_receipt"] for w in self.admin.dashboard(123)["wallets"]
                             if w["telegram_id"] == 456))

    def test_first_admin_credit_and_reversal(self):
        self.admin.apply(123, self.payload("credit", self.other))
        receipt = self.admin.details(123, self.other)["first_receipt"]
        self.assertEqual((receipt["actor"], receipt["reason"]), (123, "test"))
        row = self.ledger.overview(456, self.other)["history"][0]
        self.assertNotIn("reason", row)
        self.assertNotIn("actor", row)
        self.admin.apply(123, self.payload("reverse", self.other, entry=receipt["id"]))
        self.assertIsNone(self.admin.details(123, self.other)["first_receipt"])
        self.assertFalse(any(w["pending_receipt"] for w in self.admin.dashboard(123)["wallets"]))
        self.assertNotIn("receipt_review", self.ledger.overview(456, self.other)["history"][-1])
        with self.assertRaises(LedgerError):
            self.admin.apply(123, self.payload("check_receipt", self.other, entry=receipt["id"]))

    def test_no_retroactive_first_receipt(self):
        from contextlib import closing
        with closing(self.wallets.connect()) as db, db:
            db.execute("INSERT INTO ledger(recipient,currency,units) VALUES(?, 'USDT', '1')", (self.other,))
        self.admin.apply(123, self.payload("credit", self.other))
        self.assertIsNone(self.admin.details(123, self.other)["first_receipt"])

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
