import unittest
from unittest.mock import Mock, patch
from email.parser import BytesParser
from email.policy import default
import bot
import json
from bot import handle, keyboard, START_ANIMATION, sync_menu, valid_app


class BotTests(unittest.TestCase):
    @patch("bot.urlopen")
    def test_animation_upload_and_reuse(self, urlopen):
        response = urlopen.return_value.__enter__.return_value
        response.read.return_value = b'{"ok":true,"result":{"animation":{"file_id":"cached"}}}'
        cfg = {"main_app":True}
        api = bot.Telegram("fixture")
        bot.welcome(api, 1, cfg)
        req = urlopen.call_args.args[0]
        self.assertTrue(req.full_url.endswith("/sendAnimation"))
        raw = ("Content-Type: "+req.get_header("Content-type")+"\r\n\r\n").encode()+req.data
        fields = {p.get_param("name",header="content-disposition"):p for p in BytesParser(policy=default).parsebytes(raw).iter_parts()}
        self.assertEqual(set(fields),{"animation","chat_id","reply_markup"})
        media = fields["animation"]
        self.assertEqual(media.get_content_type(),"video/mp4")
        self.assertEqual(media.get_filename(),"runo-start.mp4")
        data = media.get_payload(decode=True)
        self.assertEqual(data, START_ANIMATION.read_bytes())
        self.assertEqual(data[4:8], b"ftyp")
        buttons = json.loads(fields["reply_markup"].get_payload(decode=True))["inline_keyboard"]
        self.assertEqual([r[0]["text"] for r in buttons],["Открыть RunoWallet","Поддержка"])
        bot.welcome(api, 2, cfg)
        self.assertNotIn("caption",json.loads(urlopen.call_args.args[0].data))
        self.assertEqual(json.loads(urlopen.call_args.args[0].data)["animation"],"cached")

    def test_media_rejected(self):
        api = Mock()
        api.call.side_effect = [bot.APIError(400,"media rejected"),{}]
        bot.welcome(api,1,{})
        method, params = api.call.call_args.args
        self.assertEqual(method,"sendMessage")
        self.assertEqual(len(params["reply_markup"]["inline_keyboard"]),2)

    def test_support_command(self):
        api = Mock()
        handle(api, {"message": {"chat": {"id": 1, "type": "private"}, "text": "/support"}}, {})
        rows = api.call.call_args.args[1]["reply_markup"]["inline_keyboard"]
        self.assertEqual(rows[0][0]["url"], "https://t.me/PiccoSupport")

    def test_unconfigured_keyboard(self):
        rows = keyboard({})["inline_keyboard"]
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0][0]["callback_data"], "app_pending")
        self.assertEqual(rows[1][0]["url"], "https://t.me/PiccoSupport")

    def test_configured_keyboard(self):
        cfg = {"mini_app_url": "https://example.com/app", "support_username": "PiccoSupport"}
        rows = keyboard(cfg)["inline_keyboard"]
        self.assertEqual(rows[0][0]["text"], "Открыть RunoWallet")
        self.assertEqual(rows[0][0]["web_app"]["url"], cfg["mini_app_url"])
        rows = keyboard(dict(cfg, main_app=True))["inline_keyboard"]
        self.assertEqual(rows[0][0]["url"], "https://t.me/RunoApp?startapp")
        self.assertEqual(rows[1][0]["url"], "https://t.me/PiccoSupport")

    def test_start_sends_banner(self):
        api = Mock()
        handle(api, {"message": {"chat": {"id": 123, "type": "private"}, "text": "/start"}}, {})
        method, params = api.call.call_args.args
        self.assertEqual(method, "sendAnimation")
        self.assertEqual(params["chat_id"], 123)
        self.assertEqual(api.call.call_args.kwargs["animation"], START_ANIMATION)
        self.assertEqual(len(params["reply_markup"]["inline_keyboard"]), 2)

    def test_callback(self):
        api = Mock()
        handle(api, {"callback_query": {"id": "test", "data": "app_pending"}}, {})
        self.assertEqual(api.call.call_args.args[0], "answerCallbackQuery")

    def test_support(self):
        api = Mock()
        handle(api, {"message": {"chat": {"id": 123, "type": "private"}, "text": "/support"}}, {})
        self.assertEqual(api.call.call_args.args[0], "sendMessage")
        self.assertIn("RunoWallet", api.call.call_args.args[1]["text"])

    def test_group_ignored(self):
        api = Mock()
        handle(api, {"message": {"chat": {"id": 123, "type": "group"}, "text": "/start"}}, {})
        api.call.assert_not_called()

    def test_menu_opens_configured_miniapp(self):
        api = Mock()
        api.call.side_effect = [{"type": "commands"}, True, [{"command": "start"}], True]
        sync_menu(api, {"mini_app_url": "https://example.com/app"})
        api.call.assert_any_call("setChatMenuButton", {"menu_button": {
            "type": "web_app", "text": "Открыть", "web_app": {"url": "https://example.com/app"}
        }})
        api.call.assert_called_with("deleteMyCommands")

    def test_menu_hides_commands_without_miniapp(self):
        api = Mock()
        api.call.side_effect = [{"type": "commands"}, True, [{"command": "start"}], True]
        sync_menu(api, {})
        api.call.assert_any_call("setChatMenuButton", {"menu_button": {"type": "default"}})
        api.call.assert_called_with("deleteMyCommands")

    def test_preserves_existing_miniapp_menu_without_local_url(self):
        api = Mock()
        api.call.side_effect = [{"type": "web_app", "web_app": {"url": "https://example.com/app"}}, []]
        sync_menu(api, {})
        self.assertEqual([call.args[0] for call in api.call.call_args_list],
                         ["getChatMenuButton", "getMyCommands"])

    def test_start_accepts_runo_username(self):
        for username in ("RunoApp", "runoapp"):
            with self.subTest(username=username):
                api = Mock()
                handle(api, {"message": {"chat": {"id": 123, "type": "private"},
                                        "text": f"/start@{username}"}}, {})
                self.assertEqual(api.call.call_args.args[0], "sendAnimation")

    def test_trial_owner_start(self):
        cfg = dict(test_owner=7, mini_app_url="https://example.com/")
        for user in [7, 8]:
            api = Mock()
            handle(api, {"message": {"chat": {"type": "private", "id": user}, "text": "/start"}}, cfg)
            method, payload = api.call.call_args.args
            self.assertEqual(method, "sendMessage")
            self.assertEqual(payload["chat_id"], user)
            if user == 7:
                btn = payload["reply_markup"]["inline_keyboard"][0][0]
                self.assertEqual(btn["web_app"]["url"], cfg["mini_app_url"])
            else:
                self.assertNotIn("reply_markup", payload)

    def test_poll_after_menu_failure(self):
        api = Mock()
        api.call.side_effect = [{"username":"RunoApp"}, {}, bot.APIError(400,"menu"), StopIteration()]
        with patch.object(bot, "Telegram", return_value=api), self.assertRaises(StopIteration):
            bot.run(dict(token="dummy", test_owner=7))
        self.assertEqual(api.call.call_args.args[0], "getUpdates")

    def test_url(self):
        self.assertTrue(valid_app("https://example.com"))
        self.assertFalse(valid_app("http://example.com"))


if __name__ == "__main__":
    unittest.main()
