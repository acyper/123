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
