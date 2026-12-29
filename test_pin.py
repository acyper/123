from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import pin
from ledger import LedgerError
from miniapp import Wallets


class PinTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.wallets = Wallets(Path(tmp.name) / "pin.sqlite3")
        pin.install(self.wallets)

    def auth(self, mode, value, replacement=None):
        return pin.authorize(self.wallets, 1, dict(mode=mode, pin=value, replacement=replacement))["session"]

    def test_setup_unlock_and_change(self):
        self.assertFalse(pin.configured(self.wallets, 1))
        for value in ("123", "12345", "abcd", 1234, None):
            with self.assertRaises(LedgerError):
                self.auth("setup", value)
        session = self.auth("setup", "0012")
        pin.install(self.wallets)
        self.assertTrue(pin.configured(self.wallets, 1))
        pin.require(self.wallets, 1, session)
        with self.assertRaises(LedgerError):
            pin.require(self.wallets, 2, session)
        with self.assertRaises(LedgerError):
            self.auth("setup", "9999")
        with self.assertRaises(LedgerError):
            self.auth("change", "1234", "9999")
        new = self.auth("change", "0012", "9999")
        with self.assertRaises(LedgerError):
            pin.require(self.wallets, 1, session)
        pin.require(self.wallets, 1, new)
        with self.assertRaises(LedgerError):
            self.auth("unlock","0012")
        self.auth("unlock", "9999")

    def test_throttle_and_expiry(self):
        with patch("pin.time.time",return_value=1000) as now:
            session = self.auth("setup", "9876")
            for _ in range(5):
                with self.assertRaises(LedgerError):
                    self.auth("unlock", "0000")
            with self.assertRaises(LedgerError) as error:
                self.auth("unlock", "9876")
            self.assertEqual(error.exception.status,429)
            now.return_value = 1062
            self.auth("unlock", "9876")
            now.return_value = 4601
            with self.assertRaises(LedgerError):
                pin.require(self.wallets, 1, session)
