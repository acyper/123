"""Single replica, persistent volume. Polling enabled only at cutover."""
import logging
import os
import threading
import time
from pathlib import Path
from http.server import ThreadingHTTPServer

import bot
from broadcasts import Broadcasts
import notifications
from miniapp import Wallets, make_handler
from wallet_api import ServiceError, configured_api


class UnavailableAccount:
    """Keep the production UI available without providing any account data."""

    def balance(self, actor):
        raise ServiceError(503)

    def overview(self, actor):
        raise ServiceError(503)

    def create(self, actor, draft, key):
        raise ServiceError(503)

    def status(self, actor, withdrawal_id):
        raise ServiceError(503)


def build_service(env):
    production = env.get("APP_ENV", "development").strip().lower() == "production"
    source = env.get("RUNO_ACCOUNT_SOURCE", "ledger").strip().lower()
    if production and source not in ("ledger", "https"):
        raise ValueError("Invalid RUNO_ACCOUNT_SOURCE")
    try:
        api = None if production and source == "ledger" else configured_api(env)
    except ValueError:
        if env.get("APP_ENV", "").strip().lower() != "production":
            raise
        logging.warning("Account API not configured or invalid. Starting bot and Mini App without account operations.")
        api = UnavailableAccount()
    token = env["BOT_TOKEN"]
    admin = env.get("ADMIN_TG_ID") or env.get("ADMIN_IDS") or env.get("ADMIN_ID")
    owner = int(admin or (0 if production else "861993183"))
    if not 0 < owner < 2**52:
        raise ValueError("Invalid ADMIN_TG_ID")
    domain = (env.get("DOMAIN") or "localhost").strip()
    if production and not env.get("DOMAIN", "").strip():
        raise ValueError("Set DOMAIN for this bot")
    url = "https://" + domain.removeprefix("https://").rstrip("/") + "/"
    if not bot.valid_app(url):
        raise ValueError("Invalid DOMAIN")
    support = bot.SUPPORT_USERNAME
    cfg = dict(token=token, test_owner=None if production else owner, admin_id=owner, support_username=support,
               mini_app_url=url, account_api=api)
    logging.debug("Account service: %s", type(api).__name__ if api else "internal ledger")
    wallets = None
    if api is None:
        volume = Path(env.get("DATA_DIR", "/app/data"))
        if not volume.is_absolute():
            raise RuntimeError("DATA_DIR must be an absolute path")
        volume.mkdir(parents=True, exist_ok=True)
        path = volume / ("runo-live.sqlite3" if production else "runo-test.sqlite3")
        if path.is_symlink():
            raise RuntimeError("Unexpected wallet file link")
        wallets = Wallets(path)
        if production:
            cfg["wallets"] = wallets
    handler = make_handler(wallets, token, trial=not production, support=support,
                           owner=owner, test_owner=None if production else owner, account_api=api)
    if wallets is not None:
        notifications.install(wallets)
    return cfg, handler, wallets


def main():
    logging.basicConfig(level=logging.DEBUG if os.getenv("DEBUG", "").lower() == "true" else logging.INFO)
    cfg, handler, wallets = build_service(os.environ)
    if not cfg.get("test_owner"):
        folder = Path(os.environ.get("DATA_DIR", "/app/data"))
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / ("subscriptions-" + cfg["token"].split(":")[0] + ".sqlite3")
        if not cfg["token"].split(":")[0].isdigit() or path.is_symlink():
            raise ValueError("Invalid broadcast configuration")
        mail = Broadcasts(path, cfg, bot.Telegram(cfg["token"]))
        cfg["broadcasts"] = handler.broadcasts = mail
    port = int(os.environ.get("PORT") or "8000")
    with ThreadingHTTPServer(("0.0.0.0", port), handler) as server:
        def run_bot():
            while True:
                try:
                    bot.run(cfg)
                    return
                except Exception as error:
                    logging.debug("Bot stopped (%s), retry in 10s", type(error).__name__)
                    logging.debug("Startup error code: %s", getattr(error, "code", None))
                    time.sleep(10)

        if os.environ.get("ENABLE_POLLING", "1") == "1":
            threading.Thread(target=run_bot, daemon=True).start()
        if wallets is not None:
            threading.Thread(target=notifications.run, args=(wallets, cfg), daemon=True).start()
        if cfg.get("broadcasts"):
            threading.Thread(target=mail.run, daemon=True).start()
        server.serve_forever()


if __name__ == "__main__":
    main()
