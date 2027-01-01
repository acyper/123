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
        self.assertEqual(rows[0][0]["url"], "https://t.me/RunoSup")

    def test_unconfigured_keyboard(self):
        rows = keyboard({})["inline_keyboard"]
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0][0]["callback_data"], "app_pending")
        self.assertEqual(rows[1][0]["url"], "https://t.me/RunoSup")

    def test_configured_keyboard(self):
        cfg = {"mini_app_url": "https://example.com/app", "support_username": "RunoSup"}
        rows = keyboard(cfg)["inline_keyboard"]
        self.assertEqual(rows[0][0]["text"], "Открыть RunoWallet")
        self.assertEqual(rows[0][0]["url"], bot.APP_LINK)
        rows = keyboard(dict(cfg, main_app=True))["inline_keyboard"]
        self.assertEqual(rows[0][0]["url"], bot.APP_LINK)
        self.assertNotIn("web_app", rows[0][0])
        rows = keyboard({"main_app": True})["inline_keyboard"]
        self.assertEqual(rows[0][0]["url"], "https://t.me/RunoApp?startapp")
        self.assertEqual(rows[1][0]["url"], "https://t.me/RunoSup")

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

    def test_unknown_private_message(self):
        for content in ({"text": "Привет"}, {"text": "/unknown"}, {"text": "@name помогите"},
                        {"photo": [{}]}, {"sticker": {}}, {"voice": {}}):
            with self.subTest(content=content):
                api = Mock()
                cfg = {"main_app": True}
                handle(api, {"message": {"chat": {"id": 123, "type": "private"}, **content}}, cfg)
                api.call.assert_called_once()
                method, params = api.call.call_args.args
                self.assertEqual(method, "sendMessage")
                self.assertEqual(params["chat_id"], 123)
                self.assertIn("откройте приложение", params["text"])
                self.assertEqual(params["reply_markup"], keyboard(cfg))

    def test_no_fallback_for_service_messages_or_other_bots(self):
        api = Mock()
        for content in ({"pinned_message": {}}, {"text": "/start@otherBot"}):
            handle(api, {"message": {"chat": {"id": 123, "type": "private"}, **content}}, {})
        api.call.assert_not_called()

    def test_group_ignored(self):
        api = Mock()
        handle(api, {"message": {"chat": {"id": 123, "type": "group"}, "text": "/start"}}, {})
        api.call.assert_not_called()

    def test_menu_opens_configured_miniapp(self):
        api = Mock()
        api.call.side_effect = [{"type": "commands"}, True, [{"command": "start"}], True]
        sync_menu(api, {"mini_app_url": "https://example.com/app"})
        api.call.assert_any_call("setChatMenuButton", {"menu_button": {
            "type": "web_app", "text": "Открыть", "web_app": {"url": bot.APP_LINK}
        }})
        api.call.assert_called_with("deleteMyCommands")

    def test_menu_hides_commands_without_miniapp(self):
        api = Mock()
        api.call.side_effect = [{"type": "commands"}, True, [{"command": "start"}], True]
        sync_menu(api, {})
        api.call.assert_any_call("setChatMenuButton", {"menu_button": {"type": "default"}})
        api.call.assert_called_with("deleteMyCommands")

    def test_removes_stale_host_menu(self):
        api = Mock()
        api.call.side_effect = [{"type": "web_app", "web_app": {"url": "https://example.com/app"}}, True, []]
        sync_menu(api, {})
        api.call.assert_any_call("setChatMenuButton", {"menu_button": {"type": "default"}})

    def test_secondary_main_app(self):
        cfg = {"main_app": True, "bot_username": "runoappbot", "mini_app_url": "https://example.com/app"}
        rows = keyboard(cfg)["inline_keyboard"]
        self.assertEqual(rows[0][0]["url"], "https://t.me/RunoAppBot?startapp")
        self.assertNotIn("example.com", json.dumps(rows))

    def test_start_accepts_runo_username(self):
        for username in ("RunoApp", "runoapp", "RunoAppBot"):
            with self.subTest(username=username):
                api = Mock()
                handle(api, {"message": {"chat": {"id": 123, "type": "private"},
                                        "text": f"/start@{username}"}}, {})
                self.assertEqual(api.call.call_args.args[0], "sendAnimation")

    def test_trial_owner_start(self):
        cfg = dict(test_owner=7, mini_app_url="https://example.com/")
        api = Mock()
        handle(api, {"message": {"chat": {"type": "private", "id": 7}, "text": "/start"}}, cfg)
        method, payload = api.call.call_args.args
        self.assertEqual(method, "sendAnimation")
        self.assertEqual(payload["chat_id"], 7)
        self.assertNotIn("caption", payload)
        self.assertEqual(len(payload["reply_markup"]["inline_keyboard"]), 2)
        btn = payload["reply_markup"]["inline_keyboard"][0][0]
        self.assertEqual(btn["url"], bot.APP_LINK)

    def test_start_from_polling_without_main_app(self):
        api = Mock()
        cfg = dict(token="dummy", test_owner=7, mini_app_url="https://example.com/")
        start = {"update_id": 1, "message": {"chat": {"type": "private", "id": 7}, "text": "/start"}}
        api.call.side_effect = [{"username": "RunoApp"}, {}, {}, True, [], [start], {}, StopIteration()]
        with patch.object(bot, "Telegram", return_value=api), self.assertRaises(StopIteration):
            bot.run(cfg)
        sent = {c.args[0]: c.args[1] for c in api.call.call_args_list if len(c.args) > 1}
        button = sent["sendAnimation"]["reply_markup"]["inline_keyboard"][0][0]
        self.assertEqual(button["url"], bot.APP_LINK)
        self.assertEqual(sent["setChatMenuButton"]["menu_button"]["web_app"]["url"], button["url"])
        self.assertNotIn("example.com", str(sent))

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
