import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import Mock
from broadcasts import Broadcasts
from bot import APIError, handle


class MailTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.api = Mock()
        self.cfg = dict(admin_id=1, main_app=True)
        self.path = Path(folder.name)/"mail.sqlite3"
        self.mail = self.cfg["broadcasts"] = Broadcasts(self.path, self.cfg, self.api)

    def admin(self, **kw):
        return self.mail.endpoint(1, True, kw or None)

    def subscribe(self, chat, *topics):
        self.mail.endpoint(chat, False, {"topics":list(topics)}, "Маша")

    def test_confirm(self):
        self.subscribe(2,"news","rates")
        self.subscribe(3,"rates")
        with self.assertRaises(PermissionError):
            self.mail.endpoint(2, True, None)
        with self.assertRaises(ValueError):
            self.admin(op="confirm", proof="fake", count=1)
        result = self.admin(op="test",text="Привет, {name}",topic="news",open=True)
        self.assertEqual(result["count"],1)
        self.assertEqual(self.api.call.call_args.args[1]["chat_id"],1)
        for _ in range(2):
            self.admin(op="confirm",**result)
        self.assertTrue(self.mail.deliver())
        self.assertFalse(self.mail.deliver())
        sent = self.api.call.call_args.args[1]
        self.assertEqual(sent["chat_id"],2)
        self.assertEqual(sent["text"],"Привет, Маша")
        self.assertEqual(self.admin()["jobs"][0]["stats"],{"sent":1})

    def test_cancel_and_unsubscribe(self):
        self.subscribe(2,"service")
        self.subscribe(3,"service")
        proof = self.admin(op="test",text="Новости")
        self.admin(op="confirm",due=int(time.time())+600,**proof)
        self.assertFalse(self.mail.deliver())
        self.mail = Broadcasts(self.path,self.cfg,self.api)
        self.subscribe(2)
        self.admin(op="cancel",id=proof["proof"])
        self.assertEqual(self.admin()["jobs"][0]["stats"],{"skipped":1,"cancelled":1})

    def test_retry(self):
        self.subscribe(2,"news")
        self.admin(op="confirm",**self.admin(op="test",text="test"))
        self.api.call.side_effect=[APIError(429,"busy",5),APIError(403,"blocked")]
        self.mail.deliver()
        self.assertFalse(self.mail.deliver())
        self.mail.pause_until=0
        self.mail.deliver()
        self.assertEqual(self.admin()["counts"]["all"],0)
        self.assertEqual(self.admin()["jobs"][0]["stats"],{"blocked":1})

    def test_schedule_and_restart(self):
        from unittest.mock import patch
        self.subscribe(2,"news")
        self.subscribe(3,"rates")
        due = int(time.time())+600
        self.admin(op="confirm",due=due,**self.admin(op="test",text="News"))
        self.subscribe(2)
        self.mail = Broadcasts(self.path,self.cfg,self.api)
        self.assertFalse(self.mail.deliver())
        with patch("broadcasts.time.time",return_value=due+1):
            self.assertTrue(self.mail.deliver())
            self.assertEqual(self.api.call.call_args.args[1]["chat_id"],3)
            self.assertFalse(self.mail.deliver())
        self.assertEqual(self.admin()["jobs"][0]["stats"],{"sent":1,"skipped":1})

    def test_media(self):
        self.subscribe(2,"news")
        def receive(actor, **msg):
            handle(self.api, {"message":{"chat":{"type":"private","id":actor},"from":{"id":actor},**msg}}, self.cfg)
        receive(2,text="/broadcast")
        receive(2,video={"file_id":"x"})
        self.assertFalse(self.admin()["draft"])
        receive(1,text="/broadcast")
        receive(1,animation={"file_id":"gif"},caption="Hi")
        self.assertEqual(self.api.call.call_args_list[-2].args[0],"sendAnimation")
        code=self.api.call.call_args.args[1]["reply_markup"]["inline_keyboard"][0][0]["callback_data"]
        handle(self.api,{"callback_query":{"data":code,"from":{"id":1},"id":"a","message":{"chat":{"id":1,"type":"private"}}}},self.cfg)
        self.mail.deliver()
        self.assertEqual(self.api.call.call_args.args[1]["animation"],"gif")
        self.assertEqual(self.api.call.call_args.args[1]["chat_id"],2)
