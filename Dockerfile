FROM python:3.14-slim
WORKDIR /app
COPY admin.py bot.py broadcasts.py ledger.py market.py miniapp.py notifications.py pin.py host.py wallet_api.py ./
COPY miniapp/ miniapp/
COPY assets/ assets/
CMD ["python", "-u", "-B", "host.py"]
