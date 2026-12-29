import unittest
from unittest.mock import Mock
from bot import handle, keyboard, START_ANIMATION, sync_menu, valid_app


class BotTests(unittest.TestCase):
    def test_unconfigured_keyboard(self):
        rows = keyboard({})["inline_keyboard"]
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0][0]["callback_data"], "app_pending")
        self.assertEqual(rows[1][0]["callback_data"], "support_pending")

    def test_configured_keyboard(self):
        cfg = {"mini_app_url": "https://example.com/app", "support_username": "PiccoSupport"}
        rows = keyboard(cfg)["inline_keyboard"]
        self.assertEqual(rows[0][0]["text"], "Открыть PiccoWallet")
        self.assertEqual(rows[0][0]["callback_data"], "open_hint")
        self.assertNotIn("example.com", str(rows))
        rows = keyboard(dict(cfg, main_app=True))["inline_keyboard"]
        self.assertEqual(rows[0][0]["url"], "https://t.me/PiccoApp?startapp")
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

    def test_start_accepts_both_usernames(self):
        for username in ("PiccoAppBot", "PiccoApp"):
            with self.subTest(username=username):
                api = Mock()
                handle(api, {"message": {"chat": {"id": 123, "type": "private"},
                                        "text": f"/start@{username}"}}, {})
                self.assertEqual(api.call.call_args.args[0], "sendAnimation")

    def test_url(self):
        self.assertTrue(valid_app("https://example.com"))
        self.assertFalse(valid_app("http://example.com"))


if __name__ == "__main__":
    unittest.main()
