import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from ledger import Ledger, LedgerError
from miniapp import Wallets


class SwapTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        wallets = Wallets(Path(temp.name) / "test.sqlite")
        self.ledger = Ledger(wallets)
        self.address = wallets.create(1, "Tester1")["address"]
        with closing(wallets.connect()) as db, db:
            db.execute("INSERT INTO ledger(recipient,currency,units) VALUES(?,'USDT','10000000')", (self.address,))
        self.body = dict(source=self.address, currency="USDT", target="RUB", amount="2",
                         request_id="swap-test-12345678", receive="199")
        self.prices = {k:dict(price=v, time=time.time()) for k,v in (("USDT","1"),("RUB","0.01"))}
        mock = patch("market.usd_prices", return_value=self.prices)
        mock.start()
        self.addCleanup(mock.stop)

    def test_duplicate(self):
        preview = self.ledger.swap(1,self.body)
        self.assertEqual(preview, dict(receive="199", fee="0.01"))
        with ThreadPoolExecutor(4) as pool:
            self.assertEqual(list(pool.map(lambda _:self.ledger.swap(1,self.body,True),range(4))),[preview]*4)
        data = self.ledger.overview(1,self.address)
        self.assertEqual(data["balances"]["USDT"],"8")
        self.assertEqual(data["balances"]["RUB"],"199")
        self.assertEqual(sum(row["swap"] for row in data["history"]),2)
        debit, = [r for r in data["history"] if r["swap"] and r["direction"]=="out"]
        self.assertEqual((debit["received"], debit["target"], debit["fee"]), ("199","RUB","0.01"))

    def test_reject(self):
        for actor, changes in [(2,{}),(1,dict(receive="200")),(1,dict(amount="12")),(1,dict(target="USDT"))]:
            with self.assertRaises(LedgerError):
                self.ledger.swap(actor,dict(self.body,**changes),True)
        self.prices["RUB"]["time"]=0
        with self.assertRaises(LedgerError):
            self.ledger.swap(1,self.body,True)
        with self.assertRaisesRegex(LedgerError,"Внешний адрес") as rejected:
            self.ledger.preview(1,self.address,"0x"+"a"*40,"USDT","2")
        self.assertEqual(rejected.exception.code,"external_recipient")
        self.assertEqual(len(self.ledger.overview(1,self.address)["history"]),1)
