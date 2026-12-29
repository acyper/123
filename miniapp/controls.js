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
  const square = 7 * size;
  context.fillStyle = "#000";
  context.fillRect(-square / 2, -square / 2, square, square);
  const scale = 5.5 * size / 130;
  context.scale(scale, scale);
  context.translate(-65, -64);
  context.fillStyle = "#fff";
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
    const mine = result.wallets.filter(w => w.telegram_id === result.owner);
    const totals = Object.entries(result.totals).map(([c,v]) => formatAmount(v)+" "+c);
    const balance = el("p", "Мои кошельки · "+mine.length+" · "+
      (balancesHidden ? "•••" : totals.join(" · ") || "Нулевой баланс"), "muted");
    const journal = action("Журнал переводов", () => adminJournal(mine), "primary");
    const recent = el("div", undefined, "sheet-list");
    showSheet("Админ-панель", [balance, journal, recent, summary, searchBox, list]);
    request("/api/admin/journal", {}).then(page => {
      for (const entry of page.items.slice(0,3)) {
        recent.append(journalRow(entry, () => adminJournal(mine, entry.id)));
      }
    }).catch(error => announce(recent,error.message,true));
  } catch (error) {
    announce(status, error.message, true);
  }
}

const journalKinds = {transfer:"Перевод", credit:"Начисление", debit:"Списание", reverse:"Компенсация"};

function journalRow(entry, open) {
  const row = action("", open, "journal-row");
  const parties = [entry.from,entry.to].map(name => name ? "@"+name : "Система");
  const addresses = [entry.source,entry.recipient].filter(Boolean).map(shortAddress);
  row.append(el("small", new Date(entry.created_at).toLocaleString("ru-RU")+" · "+journalKinds[entry.kind]),
    el("strong", formatAmount(entry.amount)+" "+entry.currency),
    el("span",parties.join(" → ")), el("small",addresses.join(" → ")));
  if (entry.reason) row.append(el("small",entry.reason));
  return row;
}

function adminJournal(mine, initialId) {
  const form = el("form", undefined, "journal-form");
  const list = el("div", undefined, "sheet-list");
  const status = el("p", "", "notice");
  const more = action("Показать ещё", () => load(false));
  const content = [action("К панели", adminPanel),form,list,status,more];
  const title = "Журнал переводов";
  function field(tag, name, label, options) {
    const control = el(tag);
    control.name = name;
    control.setAttribute("aria-label",label);
    if (options) {
      control.add(new Option(label,""));
      for (const [value,text] of options) control.add(new Option(text,value));
    }
    form.append(control);
    return control;
  }
  const query = field("input","query","Поиск по имени или адресу");
  query.type = "search";
  query.placeholder = "@имя или адрес";
  field("select","wallet","Мои кошельки",mine.map(w=>[w.address,"@"+w.username]));
  field("select","currency","Все валюты",Object.keys(tokens).map(c=>[c,c]));
  field("select","kind","Все операции",Object.entries(journalKinds));
  const period = field("select","period","За всё время",[[1,"За сутки"],[7,"За 7 дней"],[30,"За 30 дней"]]);
  const reset = action("Сбросить",()=>{form.reset();load(true);});
  form.append(reset);
  let version = 0, filters, cursor, timer;
  async function load(first) {
    clearTimeout(timer);
    if (first) {
      list.replaceChildren();
      filters = Object.fromEntries(new FormData(form));
      filters.query = query.value.trim().replace(/^@/,"");
      if (period.value) filters.start = new Date(Date.now()-Number(period.value)*86400000).toISOString();
      cursor = null;
    }
    const current = ++version;
    more.hidden = true;
    announce(status,"Загружаем операции…");
    try {
      const page = await request("/api/admin/journal",{...filters,before:cursor});
      if (current !== version) return;
      for (const entry of page.items) list.append(journalRow(entry,()=>details(entry.id)));
      cursor = page.next;
      more.hidden = !cursor;
      announce(status,list.children.length ? "" : "Операций не найдено.");
    } catch (error) {
      if (current === version) recovery(status,error.message,()=>load(first));
    }
  }
  async function details(id) {
    const scroll = sheetContent.scrollTop;
    const back = action("К журналу",()=>{
      showSheet(title,content);
      sheetContent.scrollTop = scroll;
    });
    const box = el("div",undefined,"sheet-list");
    showSheet("Операция №"+id,[back,box]);
    announce(box,"Загружаем…");
    try {
      const {items:[entry]} = await request("/api/admin/journal",{id});
      if (!entry) throw new Error("Операция не найдена.");
      box.replaceChildren(el("strong",journalKinds[entry.kind]+" · "+formatAmount(entry.amount)+" "+entry.currency),
        el("small",new Date(entry.created_at).toLocaleString("ru-RU")+" · "+Intl.DateTimeFormat().resolvedOptions().timeZone,"muted"));
      for (const [side,label,name] of [["source","Отправитель",entry.from],["recipient","Получатель",entry.to]]) {
        if (!entry[side]) continue;
        box.append(el("strong",label+" · @"+name),el("code",entry[side]),
          el("p","Баланс до и после · "+entry.balances[side].map(formatAmount).join(" → ")+" "+entry.currency,"muted"));
      }
      if (entry.actor) box.append(el("p","Администратор · "+entry.actor),el("p","Основание · "+entry.reason));
      if (entry.reverses) box.append(el("p","Компенсация операции №"+entry.reverses));
    } catch (error) { announce(box,error.message,true); }
  }
  form.onsubmit = event => {event.preventDefault();load(true);};
  form.onchange = event => {if (event.target !== query) load(true);};
  query.oninput = () => {clearTimeout(timer); timer=setTimeout(()=>load(true),250);};
  showSheet(title,content);
  load(true);
  if (initialId) details(initialId);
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
