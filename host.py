"""Single replica, persistent volume. Polling enabled only at cutover."""
import logging
import os
import threading
import time
from pathlib import Path
from http.server import ThreadingHTTPServer

import bot
import notifications
from miniapp import Wallets, make_handler


def main():
    logging.basicConfig(level=logging.DEBUG if os.getenv("DEBUG", "").lower() == "true" else logging.INFO)
    volume = Path(os.environ.get("DATA_DIR", "/app/data"))
    volume.mkdir(parents=True, exist_ok=True)
    if not volume.is_absolute():
        raise RuntimeError("DATA_DIR must be an absolute path")
    db = volume / "runo-test.sqlite3"
    # Wallets creates the schema on the first run. The database lives only in
    # the platform volume and is never committed to the repository.
    token = os.environ["BOT_TOKEN"]
    owner = int(os.environ.get("ADMIN_ID", "861993183"))
    domain = (os.environ.get("DOMAIN") or "bot-1798636335-5992-acyper.bothost.tech").strip()
    if domain.startswith("https://"):
        domain = domain[8:].rstrip("/")
    support = bot.SUPPORT_USERNAME
    cfg = dict(token=token, test_owner=owner, admin_id=owner, support_username=support)
    if domain:
        cfg["mini_app_url"] = "https://" + domain + "/"
    wallets = Wallets(db)
    handler = make_handler(wallets, token, trial=True, support=support, owner=owner, test_owner=owner)
    notifications.install(wallets)
    port = int(os.environ.get("PORT", "3000"))
    with ThreadingHTTPServer(("0.0.0.0", port), handler) as server:
        def run_bot():
            while True:
                try:
                    bot.run(cfg)
                    return
                except Exception as error:
                    logging.error("Bot stopped (%s), retry in 10s", type(error).__name__)
                    logging.debug("Startup error code: %s", getattr(error, "code", None))
                    time.sleep(10)

        if os.environ.get("ENABLE_POLLING", "1") == "1":
            threading.Thread(target=run_bot, daemon=True).start()
        threading.Thread(target=notifications.run, args=(wallets, cfg), daemon=True).start()
        server.serve_forever()


if __name__ == "__main__":
    main()
