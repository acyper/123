FROM python:3.14-slim
WORKDIR /app
COPY admin.py bot.py ledger.py market.py miniapp.py host.py ./
COPY miniapp/ miniapp/
COPY assets/ assets/
COPY seed/ seed/
CMD ["python", "-u", "-B", "host.py"]
