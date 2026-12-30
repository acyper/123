"""Telegram account HTTPS adapter. No local accounting, credentials or response bodies in logs."""
from datetime import datetime
import hashlib
from http.client import HTTPException, HTTPSConnection
import json
import logging
import re
from ssl import SSLError
from urllib.parse import urlsplit
from uuid import UUID

from ledger import PRECISION

WD_STATES = {"pending", "processing", "paid", "rejected"}
IDENTIFIER = re.compile(r"[A-Za-z0-9_-]{1,100}")
LIMIT = 1024 * 1024


class ServiceError(Exception):
    def __init__(self, status=502, message="Сервис временно недоступен"):
        super().__init__(message)
        self.status = status


def check(ok):
    if not ok:
        raise ServiceError()


def check_owner(record, actor, required=False):
    check(isinstance(record, dict))
    if required or "user_id" in record:
        if type(record.get("user_id")) is not int or record["user_id"] != actor:
            raise ServiceError(403, "Доступ к счёту ограничен.")


def identifier(value):
    check(isinstance(value, str) and IDENTIFIER.fullmatch(value))
    return value


def money(value, currency):
    check(isinstance(value, str) and re.fullmatch(r"(?:0|[1-9]\d{0,27})(?:\.\d{1,18})?", value, re.ASCII))
    check(len(value.partition(".")[2]) <= PRECISION[currency])
    return value


def timestamp(value):
    check(isinstance(value, str) and len(value) <= 40)
    try:
        stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise ServiceError() from None
    check(stamp.tzinfo is not None)
    return value


def valid_tron_address(address):
    alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
    if not isinstance(address, str) or len(address) != 34 or not address.startswith("T"):
        return False
    number = 0
    for char in address:
        if char not in alphabet:
            return False
        number = number * 58 + alphabet.index(char)
    raw = number.to_bytes(25, "big")
    checksum = hashlib.sha256(hashlib.sha256(raw[:-4]).digest()).digest()[:4]
    return raw[0] == 0x41 and raw[-4:] == checksum


def configured_api(env):
    mode = env.get("APP_ENV", "development").strip().lower()
    if mode == "development":
        # Shared hosts can inject generic API_* values unrelated to the wallet.
        # Never inspect or forward them outside explicitly selected production.
        return None
    if mode != "production":
        raise ValueError("Invalid APP_ENV")
    return WalletAPI(env.get("API_BASE_URL", ""), env.get("API_TOKEN", ""),
                     env.get("DEFAULT_CURRENCY", "USDT"))


class WalletAPI:
    def __init__(self, base, token, default):
        url = urlsplit(base)
        if (url.scheme != "https" or not url.hostname or url.username is not None
                or url.query or url.fragment or not re.fullmatch(r"[/A-Za-z0-9_-]*", url.path)
                or not re.fullmatch(r"[!-~]+", token) or default not in PRECISION):
            raise ValueError("Invalid account API configuration")
        self.host = url.hostname
        self.port = url.port
        self.prefix = url.path.rstrip("/")
        self._token = token
        self.default = default

    def _send(self, path, body=None, key=None):
        headers = {"Authorization": "Bearer " + self._token, "Accept": "application/json"}
        data = None
        if body is not None:
            data = json.dumps(body, separators=(",", ":")).encode()
            headers.update({"Content-Type": "application/json", "Idempotency-Key": key})
        # The same immutable request and key are reused on a transient transport failure.
        for attempt in range(2):
            conn = HTTPSConnection(self.host, self.port, timeout=4)
            try:
                conn.request("GET" if data is None else "POST", self.prefix + path, data, headers)
                response = conn.getresponse()
                code = response.status
                logging.debug("Account API HTTP %d", code)
                if code in (502, 503, 504) and not attempt:
                    continue
                if code in (403, 404):
                    raise ServiceError(404, "Запись недоступна.")
                if code in (400, 422):
                    raise ServiceError(422, "Проверь сумму и адрес.")
                if not 200 <= code < 300:
                    raise ServiceError(503)
                raw = response.read(LIMIT + 1)
                check(len(raw) <= LIMIT)
                result = json.loads(raw)
                check(isinstance(result, dict))
                return result
            except (SSLError, ValueError, RecursionError):
                raise ServiceError() from None
            except (HTTPException, OSError) as exc:
                logging.debug("Account transport: %s", type(exc).__name__)
                if attempt:
                    raise ServiceError(503) from None
            finally:
                conn.close()

    def balance(self, actor):
        row = self._send(f"/v1/wallet/balance?user_id={actor}")
        check_owner(row, actor, required=True)
        currency = row.get("currency", self.default)
        check(isinstance(currency, str) and currency in PRECISION)
        check(isinstance(row.get("status"), str) and row["status"])
        return dict(currency=currency, available=money(row.get("available"), currency),
                    locked=money(row.get("locked"), currency), active=row["status"] == "active")

    def overview(self, actor):
        result = self.balance(actor)
        data = self._send(f"/v1/wallet/transactions?user_id={actor}")
        check_owner(data, actor)
        check(isinstance(data.get("items"), list))
        items = []
        for row in data["items"]:
            check_owner(row, actor)
            currency = row.get("currency", result["currency"])
            check(isinstance(currency, str) and currency == result["currency"])
            item = dict(id=identifier(row.get("id")), type=identifier(row.get("type")),
                        amount=money(row.get("amount"), currency), currency=currency,
                        status=identifier(row.get("status")), created_at=timestamp(row.get("created_at")))
            if "withdrawal_id" in row:
                item["withdrawal_id"] = identifier(row["withdrawal_id"])
            items.append(item)
        result["items"] = sorted(items, key=lambda x: datetime.fromisoformat(
            x["created_at"].replace("Z", "+00:00")), reverse=True)
        return result

    @staticmethod
    def _withdrawal(actor, row):
        check_owner(row, actor)
        state = row.get("status")
        check(isinstance(state, str) and state in WD_STATES)
        return {"withdrawal_id": identifier(row.get("withdrawal_id")), "status": state}

    def status(self, actor, withdrawal_id):
        row = self._send("/v1/withdrawals/" + identifier(withdrawal_id))
        result = self._withdrawal(actor, row)
        check(result["withdrawal_id"] == withdrawal_id)
        if "user_id" not in row:
            history = self.overview(actor)["items"]
            if not any(item.get("withdrawal_id") == withdrawal_id for item in history):
                raise ServiceError(404, "Запись недоступна.")
        result["updated_at"] = timestamp(row.get("updated_at"))
        return result

    def create(self, actor, draft, key):
        try:
            request_id = UUID(key or "")
            if request_id.version != 4 or str(request_id) != key:
                raise ValueError
            if set(draft) != {"amount", "currency", "method", "requisites"}:
                raise ValueError
            if draft["method"] != "usdt_trc20" or draft["currency"] != "USDT":
                raise ValueError
            if not valid_tron_address(draft["requisites"]):
                raise ValueError
            amount = money(draft["amount"], "USDT")
            if not amount.replace(".", "").strip("0"):
                raise ValueError
        except (ValueError, ServiceError):
            raise ServiceError(400, "Проверь сумму и адрес USDT TRC20.") from None
        account = self.balance(actor)
        if not account["active"] or account["currency"] != draft["currency"]:
            raise ServiceError(409, "Вывод со счёта недоступен.")
        # Available funds must be checked atomically by the operator service; a
        # retry after a lost response may have already reserved the amount.
        row = self._send("/v1/withdrawals", dict(draft, user_id=actor), key)
        return self._withdrawal(actor, row)
