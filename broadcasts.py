"""Opt-in bot announcements. Separate storage, single sending worker."""
import json
import logging
import secrets
import sqlite3
import time
from contextlib import closing, contextmanager

import bot

TOPICS = ("news", "rates", "service")
MEDIA = {"photo": "sendPhoto", "animation": "sendAnimation", "video": "sendVideo", "text": "sendMessage"}


class Broadcasts:
    def __init__(self, path, cfg, api):
        self.path, self.cfg, self.api = path, cfg, api
        self.owner = cfg["admin_id"]
        with self.db() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS subs(chat INTEGER PRIMARY KEY, topics TEXT NOT NULL, name TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS draft(owner INTEGER PRIMARY KEY, payload TEXT, proof TEXT, waiting INTEGER);
                CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, payload TEXT, due INTEGER, created INTEGER, cancelled INTEGER DEFAULT 0);
                CREATE TABLE IF NOT EXISTS queue(job TEXT, chat INTEGER, state TEXT DEFAULT 'pending', PRIMARY KEY(job,chat));
                CREATE INDEX IF NOT EXISTS delivery ON queue(job,state);
                UPDATE queue SET state='unknown' WHERE state='sending';
            """)
        self.pause_until = 0

    @contextmanager
    def db(self):
        with closing(sqlite3.connect(self.path, timeout=5)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("BEGIN IMMEDIATE")
            yield db

    @staticmethod
    def audience(db, topic):
        return [r[0] for r in db.execute("SELECT chat FROM subs WHERE ?='all' OR instr(topics,?)>0", (topic, topic))]

    def draft(self, db):
        row = db.execute("SELECT * FROM draft WHERE owner=?", (self.owner,)).fetchone()
        return json.loads(row["payload"]) if row else {}

    def store(self, db, payload, proof="", waiting=0):
        db.execute("INSERT OR REPLACE INTO draft VALUES(?,?,?,?)",
                   (self.owner, json.dumps(payload), proof, waiting))

    def message(self, db, body):
        topic = body.get("topic", "all")
        if topic not in ("all", *TOPICS):
            raise ValueError("Выберите аудиторию.")
        data = {"topic": topic, "open": body.get("open") is True, "support": body.get("support") is True}
        if body.get("imported"):
            old = self.draft(db)
            if not old.get("source") or old["source"] != body.get("source"):
                raise ValueError("Черновик изменился. Откройте его заново.")
            return {**old, **data}
        text = body.get("text")
        if not isinstance(text, str) or not text.strip() or len(text.encode("utf-16-le")) > 8192:
            raise ValueError("Введите от 1 до 4096 символов.")
        if len(text.replace("{name}", "я"*64).encode("utf-16-le")) > 8192:
            raise ValueError("Оставьте место для имени подписчика.")
        return dict(data, kind="text", text=text.strip())

    def send(self, chat, data, name=""):
        rows = bot.keyboard(self.cfg)["inline_keyboard"]
        buttons = [row for key, row in zip(("open", "support"), rows) if data[key]]
        buttons.append([{"text": "Отписаться", "callback_data": "mail:off"}])
        kind = data["kind"]
        field = "text" if kind == "text" else "caption"
        params = {"chat_id": chat, "reply_markup": {"inline_keyboard": buttons}}
        if kind != "text":
            params[kind] = data["file"]
        if data.get("text"):
            params[field] = data["text"]
            if not data.get("source"):
                params[field] = params[field].replace("{name}", name or "друг")
        if data.get("entities"):
            params["entities" if kind == "text" else "caption_entities"] = data["entities"]
        self.api.call(MEDIA[kind], params)

    def test(self, data, name=""):
        self.send(self.owner, data, name)
        proof = secrets.token_hex(12)
        with self.db() as db:
            self.store(db, data, proof)
            return {"proof": proof, "count": len(self.audience(db, data["topic"]))}

    def confirm(self, db, body):
        key = body.get("proof")
        if not isinstance(key, str) or not key:
            raise ValueError("Сначала отправьте пробное сообщение.")
        if db.execute("SELECT 1 FROM jobs WHERE id=?", (key,)).fetchone():
            return {"ok": True}
        row = db.execute("SELECT payload FROM draft WHERE owner=? AND proof=?", (self.owner, key)).fetchone()
        if not row:
            raise ValueError("Повторите пробную отправку.")
        data = json.loads(row[0])
        chats = self.audience(db, data["topic"])
        if not chats or len(chats) != body.get("count"):
            raise ValueError("Состав подписчиков изменился или список пуст. Повторите проверку.")
        now = int(time.time())
        due = body.get("due", 0)
        if type(due) is not int or (due and not now < due <= now + 366*86400):
            raise ValueError("Выберите будущее время в пределах года.")
        db.execute("INSERT INTO jobs(id,payload,due,created) VALUES(?,?,?,?)", (key,row[0],due or now,now))
        db.executemany("INSERT INTO queue(job,chat) VALUES(?,?)", ((key, c) for c in chats))
        db.execute("DELETE FROM draft WHERE owner=?", (self.owner,))
        return {"ok": True}

    def endpoint(self, actor, admin, body, name=""):
        name = " ".join(name.split()).encode("utf-16-le")[:128].decode("utf-16-le","ignore") if isinstance(name,str) else ""
        if admin and actor != self.owner:
            raise PermissionError
        with self.db() as db:
            if not admin:
                if body is not None:
                    topics = body.get("topics")
                    if not isinstance(topics, list) or not all(t in TOPICS for t in topics):
                        raise ValueError("Выберите темы подписки.")
                    self.subscribe(db, actor, topics, name)
                row = db.execute("SELECT topics FROM subs WHERE chat=?", (actor,)).fetchone()
                return {"topics": row[0].split(",") if row else []}
            if body is None:
                jobs = []
                for row in db.execute("SELECT * FROM jobs ORDER BY rowid DESC LIMIT 50"):
                    data = json.loads(row["payload"])
                    stats = dict(db.execute("SELECT state,count(*) FROM queue WHERE job=? GROUP BY state", (row["id"],)))
                    text = " ".join(data["text"].split())
                    title = text[:72].rstrip()+"…" if len(text)>72 else text
                    jobs.append(dict(id=row["id"], title=title or data["kind"], topic=data["topic"],
                                     due=row["due"], cancelled=row["cancelled"], stats=stats))
                draft = self.draft(db)
                return {"jobs": jobs, "counts": {t: len(self.audience(db,t)) for t in ("all", *TOPICS)},
                        "draft": {k:v for k,v in draft.items() if k not in ("file","entities")}}
            op = body.get("op")
            if op == "confirm":
                return self.confirm(db, body)
            if op == "cancel" and isinstance(body.get("id"),str):
                db.execute("UPDATE jobs SET cancelled=1 WHERE id=? AND EXISTS(SELECT 1 FROM queue WHERE job=? AND state='pending')",
                           (body["id"],body["id"]))
                db.execute("UPDATE queue SET state='cancelled' WHERE job=? AND state='pending'", (body["id"],))
                return {"ok": True}
            if op not in ("save","test"):
                raise ValueError("Неизвестная команда.")
            data = self.message(db, body)
            if op == "save":
                self.store(db, data)
                return {"ok":True}
        return self.test(data, name)

    @staticmethod
    def subscribe(db, chat, topics, name=""):
        db.execute("DELETE FROM subs WHERE chat=?", (chat,))
        if topics:
            db.execute("INSERT INTO subs VALUES(?,?,?)", (chat, ",".join(topics), name))
        for row in db.execute("SELECT jobs.id,payload FROM jobs JOIN queue ON jobs.id=queue.job WHERE chat=? AND state='pending'", (chat,)).fetchall():
            if not topics or json.loads(row["payload"])["topic"] not in ("all", *topics):
                db.execute("UPDATE queue SET state='skipped' WHERE job=? AND chat=?", (row[0],chat))

    def deliver(self):
        if time.time() < self.pause_until:
            return False
        with self.db() as db:
            row = db.execute("""SELECT job,chat,payload,name FROM jobs JOIN queue ON jobs.id=queue.job JOIN subs USING(chat)
                WHERE job=(SELECT id FROM jobs WHERE due<=? AND cancelled=0
                  AND EXISTS(SELECT 1 FROM queue WHERE job=jobs.id AND state='pending')
                  ORDER BY due LIMIT 1) AND state='pending' LIMIT 1""", (time.time(),)).fetchone()
            if not row:
                return False
            job, chat, payload, name = row
            db.execute("UPDATE queue SET state='sending' WHERE job=? AND chat=?", (job,chat))
        try:
            self.send(chat, json.loads(payload), name)
            state = "sent"
        except bot.APIError as exc:
            if exc.code == 429:
                self.pause_until = time.time() + max(1,exc.retry_after or 1)
                state = "pending"
            else:
                state = "blocked" if exc.code == 403 else "unknown" if not exc.code else "failed"
        except Exception:
            state = "unknown"
        with self.db() as db:
            if state == "pending":
                if db.execute("SELECT cancelled FROM jobs WHERE id=?", (job,)).fetchone()[0]:
                    state = "cancelled"
                elif chat not in self.audience(db,json.loads(payload)["topic"]):
                    state = "skipped"
            db.execute("UPDATE queue SET state=? WHERE job=? AND chat=?", (state,job,chat))
            if state == "blocked":
                self.subscribe(db, chat, [])
        return True

    def run(self):
        while True:
            try:
                time.sleep(.08 if self.deliver() else 2)
            except Exception:
                logging.exception("Broadcast queue unavailable")
                time.sleep(5)

    def handle(self, update):
        cb = update.get("callback_query", {})
        msg = cb.get("message", {}) if cb else update.get("message", {})
        chat = msg.get("chat", {})
        actor = chat.get("id")
        if chat.get("type") != "private" or not actor:
            return False
        def reply(text, rows=None):
            params = {"chat_id": actor, "text": text}
            if rows:
                params["reply_markup"] = {"inline_keyboard": rows}
            self.api.call("sendMessage", params)
        if cb:
            code = cb.get("data", "")
            if not code.startswith("mail:") or cb.get("from", {}).get("id") != actor:
                return False
            answer = "Недоступно"
            if code == "mail:off":
                self.endpoint(actor,False,{"topics":[]})
                answer = "Вы отписались от рассылок"
            elif actor == self.owner and code.startswith("mail:go:"):
                try:
                    _, _, key, count = code.split(":")
                    self.endpoint(actor,True,{"op":"confirm","proof":key,"count":int(count)})
                    answer = "Рассылка в очереди"
                except ValueError as exc:
                    answer = str(exc)
            self.api.call("answerCallbackQuery", {"callback_query_id":cb["id"], "text":answer,"show_alert":True})
            return True
        text = msg.get("text","")
        cmd = text.split("@")[0].strip().lower()
        if cmd in ("/subscribe","/unsubscribe") and msg.get("from",{}).get("id")==actor:
            self.endpoint(actor,False,{"topics":list(TOPICS) if cmd=="/subscribe" else []},msg.get("from",{}).get("first_name",""))
            reply("Вы подписались на все темы. Отписаться — /unsubscribe" if cmd=="/subscribe" else "Вы отписались от рассылок.")
            return True
        if actor != self.owner or msg.get("from",{}).get("id") != actor:
            return False
        if cmd in ("/broadcast","/cancel"):
            with self.db() as db:
                self.store(db, self.draft(db), waiting=int(time.time())+900 if cmd=="/broadcast" else 0)
            reply("Пришлите одно сообщение с текстом, фото, GIF или видео в течение 15 минут. Оно станет черновиком. Отмена — /cancel." if cmd=="/broadcast" else "Ввод отменён.")
            return True
        if text.startswith("/"):
            return False
        with self.db() as db:
            row = db.execute("SELECT waiting FROM draft WHERE owner=?", (actor,)).fetchone()
            if not row or row[0] < time.time():
                return False
        kind = next((k for k in ("animation","video","photo","text") if msg.get(k)),None)
        if not kind or msg.get("media_group_id"):
            reply("Пришлите один файл или текст без альбома.")
            return True
        data = dict(kind=kind, source=secrets.token_hex(8), topic="all", open=True, support=True,
                    text=text or msg.get("caption",""), entities=msg.get("entities") or msg.get("caption_entities"))
        if kind != "text":
            data["file"] = (msg[kind][-1] if kind=="photo" else msg[kind])["file_id"]
        with self.db() as db:
            self.store(db,data)
        result = self.test(data)
        n = result["count"]
        rows = [[{"text":f"Отправить всем · {n}", "callback_data":f"mail:go:{result['proof']}:{n}"}]] if n else []
        reply(f"Выше — пробное сообщение. Подписчиков: {n}. Для выбора темы и времени откройте «Рассылки» в админке. /cancel отменяет подтверждение.",rows)
        return True
