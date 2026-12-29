"""Single replica, persistent volume. Polling enabled only at cutover."""
import os
import threading
from pathlib import Path
from http.server import ThreadingHTTPServer

import bot
from miniapp import Wallets, make_handler


def main():
    volume = Path(os.environ.get("DATA_DIR", "/app/data"))
    volume.mkdir(parents=True, exist_ok=True)
    if not volume.is_absolute():
        raise RuntimeError("DATA_DIR must be an absolute path")
    db = volume / "picco-trial.sqlite3"
    # Wallets creates the schema on the first run. The database lives only in
    # the platform volume and is never committed to the repository.
    token = os.environ["BOT_TOKEN"]
    owner = int(os.environ["ADMIN_ID"])
    domain = os.environ.get("DOMAIN", "").strip()
    if not domain:
        raise RuntimeError("DOMAIN is required for the Mini App URL")
    support = os.environ.get("SUPPORT_USERNAME", "")
    cfg = dict(token=token, admin_id=owner, support_username=support,
               mini_app_url="https://" + domain + "/")
    handler = make_handler(Wallets(db), token, trial=True, support=support, owner=owner)
    port = int(os.environ.get("PORT", "8000"))
    with ThreadingHTTPServer(("0.0.0.0", port), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        if os.environ.get("ENABLE_POLLING", "1") != "1":
            server.serve_forever()
            return
        try:
            bot.run(cfg)
        except Exception:
            raise SystemExit("Bot stopped. Check Telegram configuration.") from None


if __name__ == "__main__":
    main()
