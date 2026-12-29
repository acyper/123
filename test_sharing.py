import hashlib
import hmac
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import time
import unittest
from unittest.mock import patch
from urllib.parse import urlencode

from miniapp import Wallets, make_handler


class SharingTests(unittest.TestCase):
    def test_share_only_own_wallet(self):
        with TemporaryDirectory() as tmp:
            wallets = Wallets(Path(tmp) / "share.sqlite3")
            own = wallets.create(123, "Alice_1")
            other = wallets.create(456, "Other_1")
            data = {"auth_date": str(int(time.time())), "user": '{"id":123}'}
            key = hmac.digest(b"WebAppData", b"fixture", hashlib.sha256)
            check = "\n".join(f"{k}={v}" for k, v in data.items())
            data["hash"] = hmac.digest(key, check.encode(), hashlib.sha256).hex()
            headers = {"Content-Type": "application/json", "X-Telegram-Init-Data": urlencode(data)}
            handler = make_handler(wallets, "fixture", trial=True)
            with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
                thread = Thread(target=server.serve_forever)
                thread.start()
                conn = HTTPConnection("127.0.0.1", server.server_port, timeout=5)
                try:
                    conn.request("POST", "/api/pin", json.dumps(dict(mode="setup",pin="0246")), headers)
                    headers["X-Wallet-Session"] = json.load(conn.getresponse())["session"]
                    with patch("bot.Telegram.call", return_value={"id": "prepared"}) as call:
                        for wallet, status in [(other, 404), (own, 200)]:
                            body = dict(address=wallet["address"], username="Spoofed", user_id=456)
                            conn.request("POST", "/api/share", json.dumps(body), headers)
                            response = conn.getresponse()
                            self.assertEqual(response.status, status)
                            payload = json.load(response)
                        self.assertEqual(payload, {"id": "prepared"})
                        call.assert_called_once()
                        method, params = call.call_args.args
                        self.assertEqual(method, "savePreparedInlineMessage")
                        self.assertEqual(params["user_id"], 123)
                        content = params["result"]["input_message_content"]
                        self.assertEqual(content["parse_mode"], "HTML")
                        self.assertEqual(content["message_text"],
                                         "PiccoWallet\n<code>@Alice_1</code>\n<code>"+own["address"]+"</code>")
                finally:
                    conn.close()
                    server.shutdown()
                    thread.join()
