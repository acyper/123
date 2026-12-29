"""Public Kraken candles. No wallet data leaves the server."""
import json
import time
from threading import Lock
from urllib.request import urlopen
from decimal import Decimal

pairs = {k:k for k in "ETH SOL XRP BNB USDT USDC LTC TRX ADA".split()}
pairs.update(GRAM="TON", BTC="XBT", DOGE="XDG")
periods = {"1":5, "7":15, "30":60}
locks = {(k,d):Lock() for k in pairs for d in periods}
cache = {}
quote_lock = Lock()
quote_cache = {}
next_update = 0


def usd_prices():
    global next_update
    with quote_lock:
        now = int(time.time())
        if now >= next_update:
            refresh_prices(now)
            next_update = now + 30
        return {code: value for code, value in quote_cache.items()
                if now - value["time"] < 3600}


def refresh_prices(now):
    tickers = {symbol + "USD": code for code, symbol in pairs.items()}
    tickers.update(XETHZUSD="ETH", XLTCZUSD="LTC", XXBTZUSD="BTC",
                   XXRPZUSD="XRP", USDTZUSD="USDT")
    kraken = "https://api.kraken.com/0/public/Ticker?pair=" + ",".join(s+"USD" for s in pairs.values())
    coinbase = "https://api.coinbase.com/v2/exchange-rates?currency=USD"
    for source, url in (("Kraken", kraken), ("Coinbase", coinbase)):
        try:
            with urlopen(url, timeout=4) as response:
                payload = json.load(response)
            rates = payload["result"] if source == "Kraken" else payload["data"]["rates"]
        except (OSError, ValueError, KeyError, TypeError):
            continue
        if not isinstance(rates, dict):
            continue
        for symbol, raw in rates.items():
            try:
                if source == "Kraken":
                    code = tickers[symbol]
                    price = Decimal(raw["c"][0])
                else:
                    code = "GRAM" if symbol == "TON" else symbol
                    if symbol == "GRAM" or code not in (*pairs, "RUB", "UAH", "EUR", "GBP", "CNY"):
                        continue
                    if quote_cache.get(code, {}).get("time") == now:
                        continue
                    price = Decimal(1) / Decimal(raw)
                if Decimal("1e-18") <= price < 10**12:
                    quote_cache[code] = {"price": format(price, ".18f"), "time": now, "source": source}
            except (ArithmeticError, KeyError, IndexError, TypeError, ValueError):
                continue


def chart(code, days):
    key = code, days
    with locks[key]:
        expires, result = cache.get(key, (0, None))
        if expires > time.monotonic():
            return result
        step = periods[days]
        url = f"https://api.kraken.com/0/public/OHLC?pair={pairs[code]}USD&interval={step}"
        try:
            with urlopen(url, timeout=7) as response:
                data = json.load(response)["result"]
            rows = next(v for k,v in data.items() if k != "last")
            now = int(time.time())
            points = [[min(now,r[0]+step*60), r[4]] for r in rows[-int(days)*1440//step:]]
            if (len(points)<2 or now-points[-1][0]>120 or rows[-1][0]>now+60
                    or any(not 0 < Decimal(v) < 10**12 for _,v in points)):
                raise ValueError()
        except (OSError, ValueError, KeyError, IndexError, TypeError, ArithmeticError, StopIteration):
            cache[key] = time.monotonic()+8, None
            return None
        cache[key] = time.monotonic()+25, points
        return points
