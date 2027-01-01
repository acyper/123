"""RunoWallet Telegram bot — stage 1. Python 3.10+, standard library only."""
import getpass
import json
import logging
import mimetypes
import re
import secrets
import sys
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
CONFIG = ROOT / "config.local.json"
START_ANIMATION = ROOT / "assets" / "runo-start.mp4"
BOT_USERNAMES = {"runoapp", "runoappbot"}
APP_LINK = "https://t.me/RunoApp?startapp"



class APIError(Exception):
    def __init__(self, code, detail, retry_after=0):
        self.code = code
        self.retry_after = retry_after
        super().__init__(f"Telegram API: {code} — {detail}")


def valid_app(url):
    p = urlparse(url)
    return p.scheme == "https" and bool(p.hostname) and not p.username and not p.password


def configure():
    cfg = json.loads(CONFIG.read_text(encoding="utf-8")) if CONFIG.exists() else {}
    print("RunoWallet — локальная настройка. Токен не отправляется в чат.")
    token = getpass.getpass("Токен из BotFather (ввод скрыт; Enter — сохранить прежний): ").strip()
    token = token or cfg.get("token", "")
    if not re.fullmatch(r"[0-9]+:[A-Za-z0-9_-]+", token):
        raise ValueError("Неверный формат токена.")
    url = input("HTTPS-адрес Mini App (Enter — пока без изменений, '-' — очистить): ").strip()
    if url == "-":
        url = ""
    elif not url:
        url = cfg.get("mini_app_url", "")
    if url and not valid_app(url):
        raise ValueError("Адрес Mini App должен начинаться с https://.")
    support = input("Username поддержки (Enter — пока без изменений, '-' — очистить): ").strip().lstrip("@")
    if support == "-":
        support = ""
    elif not support:
        support = cfg.get("support_username", "")
    if support and not re.fullmatch(r"[A-Za-z0-9_]{5,32}", support):
        raise ValueError("Укажи только username Telegram, без ссылки.")
    if support.lower() in BOT_USERNAMES:
        raise ValueError("Поддержка должна быть отдельным аккаунтом.")
    cfg.update(token=token, mini_app_url=url, support_username=support)
    temp = CONFIG.with_suffix(".tmp")
    temp.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), encoding="utf-8")
    temp.replace(CONFIG)
    print("Настройки сохранены локально. Не отправляй config.local.json другим людям.")
    return cfg


class Telegram:
    def __init__(self, token):
        self.token = token

    def call(self, method, params=None, *, photo=None, animation=None):
        params = params or {}
        headers = {}
        upload = photo if photo is not None else animation
        if upload is None:
            data = json.dumps(params, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        else:
            boundary = "Runo" + secrets.token_hex(16)
            chunks = []
            for key, value in params.items():
                if not isinstance(value, str):
                    value = json.dumps(value, ensure_ascii=False)
                chunks.append(
                    f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n'.encode()
                    + value.encode("utf-8") + b"\r\n"
                )
            mime = mimetypes.guess_type(upload.name)[0] or "application/octet-stream"
            field = "photo" if photo is not None else "animation"
            chunks.append(
                f'--{boundary}\r\nContent-Disposition: form-data; name="{field}"; filename="{upload.name}"\r\nContent-Type: {mime}\r\n\r\n'.encode()
                + upload.read_bytes() + b"\r\n"
            )
            chunks.append(f"--{boundary}--\r\n".encode())
            data = b"".join(chunks)
            headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
        request = Request(f"https://api.telegram.org/bot{self.token}/{method}", data=data, headers=headers)
        try:
            with urlopen(request, timeout=45) as response:
                result = json.load(response)
        except HTTPError as exc:
            try:
                result = json.load(exc)
            except (ValueError, OSError):
                raise APIError(exc.code, "HTTP error") from None
        except (URLError, TimeoutError, OSError):
            raise APIError(0, "Нет соединения с Telegram. Проверь интернет.") from None
        if not result.get("ok"):
            detail = str(result.get("description", "Ошибка")).replace(self.token, "[скрыто]")
            raise APIError(result.get("error_code", 0), detail,
                           result.get("parameters", {}).get("retry_after", 0))
        return result["result"]


SUPPORT_USERNAME = "RunoSup"


def launch_url(cfg):
    # Only Telegram links belong in public keyboards, never the hosting origin.
    if cfg.get("main_app") and cfg.get("bot_username") == "runoappbot":
        return "https://t.me/RunoAppBot?startapp"
    return APP_LINK if cfg.get("main_app") or cfg.get("mini_app_url") else ""


def keyboard(cfg):
    support = cfg.get("support_username") or SUPPORT_USERNAME
    url = launch_url(cfg)
    open_button = {"text": "Открыть RunoWallet"}
    open_button.update({"url": url} if url else {"callback_data": "app_pending"})
    support_button = {"text": "Поддержка"}
    support_button["url"] = f"https://t.me/{support}"
    return {"inline_keyboard": [[open_button], [support_button]]}


def welcome(api, chat_id, cfg):
    markup = keyboard(cfg)
    params = {"chat_id": chat_id, "reply_markup": markup}
    cached = cfg.get("_start_file_id")
    if cached:
        try:
            return api.call("sendAnimation", dict(params, animation=cached))
        except APIError as error:
            if error.code != 400:
                raise
            cfg.pop("_start_file_id", None)
    try:
        result = api.call("sendAnimation", params, animation=START_ANIMATION)
        file_id = result.get("animation", {}).get("file_id")
        if isinstance(file_id, str) and file_id:
            cfg["_start_file_id"] = file_id
        return result
    except APIError as error:
        if error.code not in (400, 413, 415):
            raise
        logging.debug("Welcome animation rejected (%s)", error.code)
    except OSError:
        logging.debug("Welcome animation unavailable")
    return api.call("sendMessage", {"chat_id": chat_id, "text": "RunoWallet", "reply_markup": markup})


def handle(api, update, cfg):
    if cfg.get("broadcasts") and cfg["broadcasts"].handle(update):
        return
    if cfg.get("test_owner") and cfg.get("account_api") is None:
        message = update.get("message", {})
        chat = message.get("chat", {})
        if chat.get("id") != cfg["test_owner"]:
            if (chat.get("type") == "private" and chat.get("id") and
                    message.get("text", "").lower().split("@")[0].split()[:1] == ["/start"]):
                logging.debug("Start denied by owner check")
                api.call("sendMessage", {"chat_id": chat["id"], "text": "Доступ ограничен. Войдите с аккаунта владельца."})
            return
    callback = update.get("callback_query")
    if callback:
        notices = {
            "open_hint": "Нажми «Открыть» слева от поля сообщения в чате с RunoWallet.",
            "app_pending": "Mini App ещё в разработке.",
            "support_pending": "Поддержка RunoWallet — @" + (cfg.get("support_username") or SUPPORT_USERNAME),
        }
        api.call("answerCallbackQuery", {"callback_query_id": callback["id"],
                 "text": notices.get(callback.get("data"), "Неизвестная команда."), "show_alert": True})
        return
    msg = update.get("message", {})
    chat = msg.get("chat", {})
    if chat.get("type") != "private":
        return
    words = msg.get("text", "").strip().split(maxsplit=1)
    cmd = words[0].lower() if words else ""
    if cmd.startswith("/") and "@" in cmd:
        cmd, target = cmd.rsplit("@", 1)
        if target not in BOT_USERNAMES:
            return
    if cmd in ("/start", "/wallet"):
        welcome(api, chat["id"], cfg)
    elif cmd == "/balance" and cfg.get("wallets"):
        api.call("sendMessage", {"chat_id": chat["id"],
                 "text": "Открой кошелёк и введи PIN, чтобы посмотреть баланс.",
                 "reply_markup": keyboard(cfg)})
    elif cmd == "/balance" and cfg.get("account_api"):
        from wallet_api import ServiceError
        try:
            row = cfg["account_api"].balance(chat["id"])
            text = f"Баланс · {row['available']} {row['currency']}\nЗарезервировано · {row['locked']} {row['currency']}"
        except ServiceError:
            text = "Сервис временно недоступен"
        api.call("sendMessage", {"chat_id": chat["id"], "text": text})
    elif cmd == "/support":
        args = {"chat_id": chat["id"], "text": "Связаться со службой поддержки RunoWallet:",
                "reply_markup": {"inline_keyboard": [keyboard(cfg)["inline_keyboard"][1]]}}
        api.call("sendMessage", args)
    elif words or any(key in msg for key in (
        "photo", "video", "sticker", "animation", "voice", "video_note", "audio",
        "document", "contact", "location", "venue", "poll", "dice", "story", "game",
    )):
        api.call("sendMessage", {
            "chat_id": chat["id"],
            "text": "<b>RunoWallet</b>\n\nДля управления кошельком откройте приложение. "
                    "Если у вас возникли вопросы, обратитесь в службу поддержки.",
            "parse_mode": "HTML",
            "reply_markup": keyboard(cfg),
        })


def sync_menu(api, cfg):
    url = launch_url(cfg)
    current = api.call("getChatMenuButton")
    if url:
        if not valid_app(url):
            raise ValueError("Адрес Mini App должен начинаться с https://.")
        desired = {"type": "web_app", "text": "Открыть", "web_app": {"url": url}}
        if current != desired:
            api.call("setChatMenuButton", {"menu_button": desired})
    elif current.get("type") in ("commands", "web_app"):
        api.call("setChatMenuButton", {"menu_button": {"type": "default"}})
    if api.call("getMyCommands"):
        api.call("deleteMyCommands")


def run(cfg):
    api = Telegram(cfg["token"])
    me = api.call("getMe")
    if me.get("username", "").lower() not in BOT_USERNAMES:
        raise ValueError(f"Этот токен принадлежит другому боту: @{me.get('username', '?')}.")
    webhook = api.call("getWebhookInfo")
    if webhook.get("url"):
        raise ValueError("У бота уже настроен webhook. Не удаляем его автоматически; сообщи разработчику.")
    cfg["bot_username"] = me["username"].lower()
    cfg["main_app"] = bool(me.get("has_main_web_app"))
    try:
        sync_menu(api, cfg)
        check_at = time.monotonic() + 300
    except APIError as exc:
        logging.debug("Menu setup failed (%s), polling continues", exc.code)
        check_at = time.monotonic() + 30
    logging.debug("Polling started")
    offset = None
    while True:
        params = {"timeout": 25, "allowed_updates": ["message", "callback_query"]}
        if offset is not None:
            params["offset"] = offset
        try:
            if time.monotonic() >= check_at:
                check_at = time.monotonic() + 300
                sync_menu(api, cfg)
            updates = api.call("getUpdates", params)
        except APIError as exc:
            if exc.code in (401, 403, 409):
                raise
            logging.debug("Polling retry (%s)", exc.code)
            time.sleep(5)
            continue
        for update in updates:
            try:
                handle(api, update, cfg)
            except APIError as exc:
                logging.debug("Update failed (%s)", exc.code)
            offset = update["update_id"] + 1


def main():
    try:
        if "--configure" in sys.argv:
            configure()
            return
        cfg = json.loads(CONFIG.read_text(encoding="utf-8")) if CONFIG.exists() else configure()
        run(cfg)
    except KeyboardInterrupt:
        print("\nБот остановлен.")
    except (APIError, ValueError, OSError) as exc:
        # Never expose credentials in a traceback or log.
        print("Ошибка:", exc)
        sys.exit(1)


if __name__ == "__main__":
    main()
