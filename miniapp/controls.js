const qrLoads = new Map();
function qrLibrary(name) {
  if (!qrLoads.has(name)) qrLoads.set(name, new Promise((resolve,reject)=>{
    const script = document.createElement("script");
    script.src = "/" + name + ".js";
    script.onload = resolve;
    script.onerror = () => {
      qrLoads.delete(name);
      reject(new Error("Не удалось загрузить QR. Попробуй ещё раз."));
    };
    document.head.append(script);
  }));
  return qrLoads.get(name);
}

function walletQR(address) {
  const box = el("figure", undefined, "qr-box");
  const matrix = qrcode(0, "H");
  matrix.addData(address, "Byte");
  matrix.make();
  const cells = matrix.getModuleCount();
  const canvas = el("canvas");
  const size = 10;
  canvas.width = canvas.height = (cells + 8) * size;
  canvas.setAttribute("aria-label", "QR-код внутреннего адреса PiccoWallet");
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#061527";
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      if (matrix.isDark(y, x)) context.fillRect((x + 4) * size, (y + 4) * size, size, size);
    }
  }
  // Reserve nine whole modules, including a white margin around the mark.
  const center = canvas.width / 2;
  const badge = 9 * size;
  context.save();
  context.translate(center, center);
  context.fillStyle = "#fff";
  context.fillRect(-badge / 2, -badge / 2, badge, badge);
  const scale = 7 * size / 130;
  context.scale(scale, scale);
  context.translate(-65, -64);
  context.fillStyle = "#061527";
  context.fill(new Path2D($("#diamond").getAttribute("d")), "evenodd");
  context.restore();
  box.append(canvas, el("figcaption", "PiccoWallet"));
  return box;
}

function qrUpload() {
  const box = el("div", undefined, "sheet-actions");
  const input = el("input");
  input.type = "file";
  input.accept = "image/png,image/jpeg,image/webp";
  input.hidden = true;
  const message = el("p", "", "notice");
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      if (file.size > 12000000) throw new Error("Слишком большой файл");
      await qrLibrary("jsQR");
      const image = await createImageBitmap(file);
      const canvas = el("canvas");
      const scale = Math.min(1, 1500 / Math.max(image.width, image.height));
      canvas.width = Math.round(image.width * scale);
      canvas.height = Math.round(image.height * scale);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      image.close();
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(pixels.data, pixels.width, pixels.height);
      if (!code || !/^(?:PiC[1-9A-HJ-NP-Za-km-z]{41}|PCW_[0-9A-F]{32})$/.test(code.data)) {
        throw new Error("Неверный код");
      }
      if (sheet.open && box.isConnected) transferForm(code.data);
    } catch {
      announce(message, "QR-код PiccoWallet не распознан. Выбери чёткое изображение до 12 МБ.", true);
    } finally {
      input.value = "";
    }
  };
  box.append(input, action("Выбрать QR из фото", () => input.click(), "primary"), message);
  return box;
}

const adminLabels = {
  credit: "Начислить", debit: "Списать", reverse: "Отменить операцию",
  block: "Заблокировать аккаунт", unblock: "Разблокировать аккаунт",
};

async function adminPanel() {
  const status = el("p", "Загружаем кошельки…", "notice");
  showSheet("Админ-панель", [status]);
  try {
    const result = await request("/api/admin/wallets");
    if (!sheet.open || !status.isConnected) return;
    const searchBox = el("input");
    searchBox.type = "search";
    searchBox.placeholder = "Имя, адрес или Telegram ID";
    searchBox.setAttribute("aria-label", searchBox.placeholder);
    const list = el("div", undefined, "sheet-list admin-list");
    const count = new Set(result.wallets.map(wallet => wallet.telegram_id)).size;
    const summary = el("p", "Аккаунты · " + count + "     Кошельки · " + result.wallets.length, "muted");
    function filter() {
      const term = searchBox.value.trim().replace(/^@/, "").toLowerCase();
      const matches = result.wallets.filter(wallet =>
        [wallet.username, wallet.address, String(wallet.telegram_id)].some(value => value.toLowerCase().includes(term)));
      list.replaceChildren();
      for (const wallet of matches) {
        const button = action("@" + wallet.username, () => adminWallet(wallet, result.owner), "secondary wallet-choice");
        button.append(el("small", "ID " + wallet.telegram_id + (wallet.blocked ? " · Заблокирован" : "")));
        list.append(button);
      }
      if (!matches.length) list.append(el("p", "Кошельки не найдены.", "muted"));
    }
    searchBox.oninput = filter;
    filter();
    showSheet("Админ-панель", [summary, searchBox, list]);
  } catch (error) {
    announce(status, error.message, true);
  }
}

async function adminWallet(wallet, owner) {
  const status = el("p", "Загружаем операции…", "notice");
  showSheet("@" + wallet.username, [status]);
  try {
    const info = await request("/api/admin/wallets/" + encodeURIComponent(wallet.address));
    if (!sheet.open || !status.isConnected) return;
    const box = el("div", undefined, "sheet-list");
    box.append(action("Все кошельки", adminPanel), el("code", wallet.address));
    const balances = Object.entries(info.balances).map(([code, value]) => formatAmount(value) + " " + code);
    box.append(el("p", balances.join(" · ") || "Нулевой баланс"));
    function manage(kind, operation) {
      adminForm(wallet, owner, kind, operation);
    }
    box.append(action("Начислить", () => manage("credit"), "primary"), action("Списать", () => manage("debit")));
    if (owner !== wallet.telegram_id) {
      const kind = wallet.blocked ? "unblock" : "block";
      box.append(action(adminLabels[kind], () => manage(kind)));
    }
    box.append(el("h3", "Операции кошелька"));
    for (const entry of info.history) {
      const item = el("div", undefined, "audit-item");
      const parties = (entry.from ? "@" + entry.from : "Начисление") + " → " +
        (entry.to ? "@" + entry.to : "Списание");
      item.append(el("strong", "№" + entry.id + " · " + formatAmount(entry.amount) + " " + entry.currency),
        el("p", parties), el("small", new Date(entry.created_at).toLocaleString("ru-RU")));
      if (entry.reason) item.append(el("p", entry.reason));
      if (entry.reversed || entry.reverses) {
        item.append(el("p", entry.reversed ? "Отменена" : "Отмена №" + entry.reverses));
      } else item.append(action("Отменить операцию", () => manage("reverse", entry)));
      box.append(item);
    }
    if (!info.history.length) box.append(el("p", "Операций пока нет.", "muted"));
    box.append(el("h3", "Журнал аккаунта"));
    for (const entry of info.audit) {
      const item = el("div", undefined, "audit-item");
      item.append(el("strong", adminLabels[entry.action] + (entry.entry ? " · №" + entry.entry : "")),
        el("p", entry.reason), el("small", new Date(entry.created_at).toLocaleString("ru-RU")));
      box.append(item);
    }
    showSheet("@" + wallet.username, [box]);
  } catch (error) {
    announce(status, error.message, true);
  }
}

function adminForm(wallet, owner, kind, entry) {
  const form = el("form", undefined, "sheet-list");
  const accountAction = kind === "block" || kind === "unblock";
  const subject = accountAction ? "Все кошельки Telegram ID " + wallet.telegram_id : "@" + wallet.username;
  form.append(el("p", subject));
  function field(text, tag = "input") {
    const label = el("label", text);
    const input = el(tag);
    input.required = true;
    label.append(input);
    form.append(label);
    return input;
  }
  let currency, amount;
  if (kind === "credit" || kind === "debit") {
    currency = field("Валюта", "select");
    for (const code of Object.keys(tokens)) currency.add(new Option(code, code));
    amount = field("Сумма");
    amount.inputMode = "decimal";
    amount.maxLength = 31;
  }
  if (entry) form.append(el("p", "№" + entry.id + " · " + formatAmount(entry.amount) + " " + entry.currency));
  const reason = field("Основание");
  reason.maxLength = 250;
  const submit = el("button", "Проверить", "primary");
  form.append(submit, action("Назад", () => adminWallet(wallet, owner)));
  form.onsubmit = event => {
    event.preventDefault();
    const body = { action: kind, address: wallet.address, reason: reason.value.trim(), request_id: crypto.randomUUID() };
    let summary = subject;
    if (amount) {
      body.amount = amount.value.trim().replace(",", ".");
      body.currency = currency.value;
      summary += " · " + body.amount + " " + body.currency;
    }
    if (entry) {
      body.entry = entry.id;
      summary += " · №" + entry.id + " · " + entry.amount + " " + entry.currency;
    }
    const status = el("p", "", "notice");
    const controls = el("div", undefined, "sheet-actions");
    const back = action("Изменить", () => showSheet(adminLabels[kind], [form]));
    const confirm = action("Подтвердить", async () => {
      confirm.disabled = back.disabled = true;
      try {
        const result = await request("/api/admin/actions", body);
        loadOverview();
        if (sheet.open && controls.isConnected) {
          showSheet("Выполнено", [el("p", "Запись журнала №" + result.id), action("К кошелькам", adminPanel)]);
        }
      } catch (error) {
        announce(status, error.message, true);
        confirm.disabled = back.disabled = false;
      }
    }, "primary");
    controls.append(confirm, back);
    showSheet(adminLabels[kind], [el("p", summary), el("p", body.reason, "muted"), status, controls]);
  };
  showSheet(adminLabels[kind], [form]);
}
