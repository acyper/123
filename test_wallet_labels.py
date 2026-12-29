from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from ledger import Ledger
from miniapp import Wallets, RequestError


class WalletLabelTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "wallet.sqlite3"
        self.wallets = Wallets(self.path)

    def test_owner_only_and_persistent(self):
        legacy = self.wallets.create(100, "Sender_1")
        named = self.wallets.create(200, "Receiver_1", "Trips", "🏝️")
        reopened = Wallets(self.path)
        self.assertEqual(reopened.list(100), [legacy])
        self.assertEqual(reopened.list(200), [named])
        self.assertEqual(named["label"], "Trips")
        ledger = Ledger(reopened)
        with closing(reopened.connect()) as db, db:
            db.execute("INSERT INTO ledger(recipient,currency,units) VALUES(?,?,?)",
                       (legacy["address"],"RUB","300"))
        preview = ledger.preview(100,legacy["address"],"Receiver_1","RUB","1")
        self.assertEqual(preview["username"],"Receiver_1")
        self.assertNotIn("label", preview)
        self.assertNotIn("emoji", preview)
        ledger.transfer(100,legacy["address"],"Receiver_1","RUB","1","test-label-privacy")
        self.assertNotIn("Trips",str(ledger.overview(100,legacy["address"])))

    def test_limits_and_custom_emoji(self):
        for label, emoji in [("X"*33,""),("ok","text"),("ok","🔥🔥"),([],None)]:
            with self.assertRaises(RequestError):
                self.wallets.create(1,"Wallet_1",label,emoji)
        self.assertEqual(self.wallets.list(1), [])
        self.wallets.create(1,"Wallet_1","X"*32,"👩🏽‍💻")
        self.wallets.create(1,"Wallet_2","Travel","🇯🇵")
        self.wallets.create(1,"Wallet_3","Spare","")
        self.assertEqual(len(self.wallets.list(1)),3)
