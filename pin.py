"""One PIN per verified Telegram account. No plaintext PIN or session in SQLite."""
from contextlib import closing
import hashlib
import hmac
import re
import secrets
import time

from ledger import LedgerError


def install(wallets):
    with closing(wallets.connect()) as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS wallet_pin (
                actor INTEGER PRIMARY KEY, salt BLOB NOT NULL, verifier BLOB NOT NULL,
                failures INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS wallet_sessions (
                digest BLOB PRIMARY KEY, actor INTEGER NOT NULL, expires INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS session_expiry ON wallet_sessions(expires);
        """)


def configured(wallets, actor):
    with closing(wallets.connect()) as db:
        return bool(db.execute("SELECT 1 FROM wallet_pin WHERE actor=?", (actor,)).fetchone())


def require(wallets, actor, session):
    with closing(wallets.connect()) as db:
        if not session or not db.execute(
            "SELECT 1 FROM wallet_sessions WHERE actor=? AND digest=? AND expires>?",
            (actor, hashlib.sha256(session.encode()).digest(), time.time())
        ).fetchone():
            raise LedgerError(423, "Введи PIN-код.")


def derive(value, salt):
    return hashlib.scrypt(value.encode(), salt=salt, n=2**15, r=8, p=3, maxmem=64*1024**2)


def authorize(wallets, actor, body):
    mode, value, replacement = (body.get(k) for k in ("mode", "pin", "replacement"))
    if mode not in ("setup", "unlock", "change") or any(
        not isinstance(v, str) or not re.fullmatch("[0-9]{4}", v)
        for v in ([value, replacement] if mode == "change" else [value])
    ):
        raise LedgerError(400, "Нужны четыре цифры.")
    now = int(time.time())
    with closing(wallets.connect()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT * FROM wallet_pin WHERE actor=?", (actor,)).fetchone()
        if bool(row) != (mode != "setup"):
            raise LedgerError(409, "Открой приложение заново.")
        if row and row["blocked"] > now:
            raise LedgerError(429, "Слишком много попыток. Попробуй позже.")
        if row and not hmac.compare_digest(derive(value, row["salt"]), row["verifier"]):
            failures = row["failures"] + 1
            delay = 0 if failures < 5 else min(3600, 60 * 2**min(6, failures-5))
            db.execute("UPDATE wallet_pin SET failures=?, blocked=? WHERE actor=?",
                       (failures, now+delay, actor))
            db.commit()
            if delay:
                raise LedgerError(429, "Слишком много попыток. Попробуй позже.")
            raise LedgerError(403, "Неверный PIN-код.")
        if mode != "unlock":
            salt = secrets.token_bytes(16)
            db.execute("INSERT OR REPLACE INTO wallet_pin(actor,salt,verifier) VALUES(?,?,?)",
                       (actor, salt, derive(replacement if row else value, salt)))
            db.execute("DELETE FROM wallet_sessions WHERE actor=?", (actor,))
        else:
            db.execute("UPDATE wallet_pin SET failures=0, blocked=0 WHERE actor=?", (actor,))
        session = secrets.token_urlsafe(32)
        db.execute("DELETE FROM wallet_sessions WHERE expires<=?", (now,))
        db.execute("INSERT INTO wallet_sessions VALUES(?,?,?)",
                   (hashlib.sha256(session.encode()).digest(), actor, now+3600))
        return {"session": session}
