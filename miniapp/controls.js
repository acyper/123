const qrLoads = new Map();
function qrLibrary(name) {
  if (!qrLoads.has(name)) qrLoads.set(name, new Promise((resolve,reject)=>{
    const script = document.createElement("script");
    script.src = "/" + name + ".js";
    script.onload = resolve;
    script.onerror = () => {
      qrLoads.delete(name);
      reject(new Error(tr("Не удалось загрузить QR. Попробуй ещё раз.")));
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
  canvas.setAttribute("aria-label", tr("QR-код внутреннего адреса PiccoWallet"));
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
  context.fillStyle = "#061527";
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
      if (file.size > 12000000) throw new Error(tr("Слишком большой файл"));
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
        throw new Error(tr("Неверный код"));
      }
      if (sheet.open && box.isConnected) transferForm(code.data);
    } catch {
      announce(message, tr("QR-код PiccoWallet не распознан. Выбери чёткое изображение до 12 МБ."), true);
    } finally {
      input.value = "";
    }
  };
  box.append(input, action(tr("Выбрать QR из фото"), () => input.click(), "primary"), message);
  return box;
}

const adminLabels = {
  get credit() { return tr("Начислить"); },
  get debit() { return tr("Списать"); },
  get reverse() { return tr("Отменить операцию"); },
  get block() { return tr("Заблокировать аккаунт"); },
  get unblock() { return tr("Разблокировать аккаунт"); }
};

async function adminPanel() {
  const status = el("p", tr("Загружаем кошельки…"), "notice");
  showSheet(tr("Админ-панель"), [status]);
  try {
    const result = await request("/api/admin/wallets");
    if (!sheet.open || !status.isConnected) return;
    const searchBox = el("input");
    searchBox.type = "search";
    searchBox.placeholder = tr("Имя, адрес или Telegram ID");
    searchBox.setAttribute("aria-label", searchBox.placeholder);
    const list = el("div", undefined, "sheet-list admin-list");
    const count = new Set(result.wallets.map(wallet => wallet.telegram_id)).size;
    const summary = el("p", tr("Аккаунты · ") + count + tr("     Кошельки · ") + result.wallets.length, "muted");
    function filter() {
      const term = searchBox.value.trim().replace(/^@/, "").toLowerCase();
      const matches = result.wallets.filter(wallet =>
        [wallet.username, wallet.address, String(wallet.telegram_id)].some(value => value.toLowerCase().includes(term)));
      list.replaceChildren();
      for (const wallet of matches) {
        const button = action("@" + wallet.username, () => adminWallet(wallet, result.owner), "secondary wallet-choice");
        button.append(el("small", "ID " + wallet.telegram_id + (wallet.blocked ? tr(" · Заблокирован") : "")));
        list.append(button);
      }
      if (!matches.length) list.append(el("p", tr("Кошельки не найдены."), "muted"));
    }
    searchBox.oninput = filter;
    filter();
    const mine = result.wallets.filter(w => w.telegram_id === result.owner);
    const totals = Object.entries(result.totals).map(([c,v]) => formatAmount(v)+" "+c);
    const balance = el("p", tr("Мои кошельки · ")+mine.length+" · "+
      (balancesHidden ? "•••" : totals.join(" · ") || tr("Нулевой баланс")), "muted");
    const journal = action(tr("Журнал переводов"), () => adminJournal(mine), "primary");
    const recent = el("div", undefined, "sheet-list");
    showSheet(tr("Админ-панель"), [balance, journal, action("Заявки",()=>reviewAdmin()), recent, summary, searchBox, list]);
    request("/api/admin/journal", {}).then(page => {
      for (const entry of page.items.slice(0,3)) {
        recent.append(journalRow(entry, () => adminJournal(mine, entry.id)));
      }
    }).catch(error => announce(recent,error.message,true));
  } catch (error) {
    announce(status, error.message, true);
  }
}

const journalKinds = {
  get transfer() { return tr("Перевод"); }, get credit() { return tr("Начисление"); },
  get debit() { return tr("Списание"); }, get reverse() { return tr("Компенсация"); }
};

function journalRow(entry, open) {
  const row = action("", open, "journal-row");
  const parties = [entry.from,entry.to].map(name => name ? "@"+name : tr("Система"));
  const date = new Date(entry.created_at).toLocaleString(locale,{
    day:"2-digit", month:"2-digit", year:"2-digit", hour:"2-digit", minute:"2-digit"
  });
  row.append(el("span",parties.join(" → ")), el("strong",formatAmount(entry.amount)+" "+entry.currency),
    el("small",date+" · "+journalKinds[entry.kind]));
  return row;
}

function adminJournal(mine, initialId) {
  const form = el("form", undefined, "journal-form");
  const list = el("div", undefined, "sheet-list");
  const status = el("p", "", "notice");
  const more = action(tr("Показать ещё"), () => load(false));
  list.classList.add("journal-list");
  const filtersBox = el("details");
  filtersBox.append(el("summary",isEnglish ? "Filters" : "Фильтры"),form);
  const content = [action(tr("К панели"), adminPanel),filtersBox,list,status,more];
  const title = tr("Журнал переводов");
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
  const query = field("input","query",tr("Поиск по имени или адресу"));
  query.type = "search";
  query.placeholder = tr("@имя или адрес");
  field("select","wallet",tr("Мои кошельки"),mine.map(w=>[w.address,"@"+w.username]));
  field("select","currency",tr("Все валюты"),Object.keys(tokens).map(c=>[c,c]));
  field("select","kind",tr("Все операции"),Object.entries(journalKinds));
  const period = field("select","period",tr("За всё время"),[[1,tr("За сутки")],[7,tr("За 7 дней")],[30,tr("За 30 дней")]]);
  const reset = action(tr("Сбросить"),()=>{form.reset();load(true);});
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
    announce(status,tr("Загружаем операции…"));
    try {
      const page = await request("/api/admin/journal",{...filters,before:cursor});
      if (current !== version) return;
      for (const entry of page.items) list.append(journalRow(entry,()=>details(entry.id)));
      cursor = page.next;
      more.hidden = !cursor;
      announce(status,list.children.length ? "" : tr("Операций не найдено."));
    } catch (error) {
      if (current === version) recovery(status,error.message,()=>load(first));
    }
  }
  async function details(id) {
    const scroll = sheetContent.scrollTop;
    const back = action(tr("К журналу"),()=>{
      showSheet(title,content);
      sheetContent.scrollTop = scroll;
    });
    const box = el("div",undefined,"sheet-list");
    showSheet(tr("Операция №")+id,[back,box]);
    announce(box,tr("Загружаем…"));
    try {
      const {items:[entry]} = await request("/api/admin/journal",{id});
      if (!entry) throw new Error(tr("Операция не найдена."));
      box.replaceChildren(el("strong",journalKinds[entry.kind]+" · "+formatAmount(entry.amount)+" "+entry.currency),
        el("small",new Date(entry.created_at).toLocaleString(locale)+" · "+Intl.DateTimeFormat().resolvedOptions().timeZone,"muted"));
      for (const [side,label,name] of [["source",tr("Отправитель"),entry.from],["recipient",tr("Получатель"),entry.to]]) {
        if (!entry[side]) continue;
        box.append(el("strong",label+" · @"+name),el("code",entry[side]),
          el("p",tr("Баланс до и после · ")+entry.balances[side].map(formatAmount).join(" → ")+" "+entry.currency,"muted"));
      }
      if (entry.actor) box.append(el("p",tr("Администратор · ")+entry.actor),el("p",tr("Основание · ")+entry.reason));
      if (entry.reverses) box.append(el("p",tr("Компенсация операции №")+entry.reverses));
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
  const status = el("p", tr("Загружаем операции…"), "notice");
  showSheet("@" + wallet.username, [status]);
  try {
    const info = await request("/api/admin/wallets/" + encodeURIComponent(wallet.address));
    if (!sheet.open || !status.isConnected) return;
    const box = el("div", undefined, "sheet-list");
    box.append(action(tr("Все кошельки"), adminPanel), el("code", wallet.address));
    const balances = Object.entries(info.balances).map(([code, value]) => formatAmount(value) + " " + code);
    box.append(el("p", balances.join(" · ") || tr("Нулевой баланс")));
    function manage(kind, operation) {
      adminForm(wallet, owner, kind, operation);
    }
    box.append(action(tr("Начислить"), () => manage("credit"), "primary"), action(tr("Списать"), () => manage("debit")));
    if (owner !== wallet.telegram_id) {
      const kind = wallet.blocked ? "unblock" : "block";
      box.append(action(adminLabels[kind], () => manage(kind)));
    }
    box.append(el("h3", tr("Операции кошелька")));
    for (const entry of info.history) {
      const item = el("div", undefined, "audit-item");
      const parties = (entry.from ? "@" + entry.from : tr("Начисление")) + " → " +
        (entry.to ? "@" + entry.to : tr("Списание"));
      item.append(el("strong", "№" + entry.id + " · " + formatAmount(entry.amount) + " " + entry.currency),
        el("p", parties), el("small", new Date(entry.created_at).toLocaleString(locale)));
      if (entry.reason) item.append(el("p", entry.reason));
      if (entry.reversed || entry.reverses) {
        item.append(el("p", entry.reversed ? tr("Отменена") : tr("Отмена №") + entry.reverses));
      } else item.append(action(tr("Отменить операцию"), () => manage("reverse", entry)));
      box.append(item);
    }
    if (!info.history.length) box.append(el("p", tr("Операций пока нет."), "muted"));
    box.append(el("h3", tr("Журнал аккаунта")));
    for (const entry of info.audit) {
      const item = el("div", undefined, "audit-item");
      item.append(el("strong", adminLabels[entry.action] + (entry.entry ? " · №" + entry.entry : "")),
        el("p", entry.reason), el("small", new Date(entry.created_at).toLocaleString(locale)));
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
  const subject = accountAction ? tr("Все кошельки Telegram ID ") + wallet.telegram_id : "@" + wallet.username;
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
    currency = field(tr("Валюта"), "select");
    for (const code of Object.keys(tokens)) currency.add(new Option(code, code));
    amount = field(tr("Сумма"));
    amount.inputMode = "decimal";
    amount.pattern="[0-9]+([.,][0-9]{1,2})?";
    amount.maxLength = 31;
  }
  if (entry) form.append(el("p", "№" + entry.id + " · " + formatAmount(entry.amount) + " " + entry.currency));
  const reason = field(tr("Основание"));
  reason.maxLength = 250;
  const submit = el("button", tr("Проверить"), "primary");
  form.append(submit, action(tr("Назад"), () => adminWallet(wallet, owner)));
  form.onsubmit = event => {
    event.preventDefault();
    const body = { action: kind, address: wallet.address, reason: reason.value.trim(), request_id: crypto.randomUUID() };
    let summary = subject;
    if (amount) {
      body.amount = amount.value.trim().replace(",", ".");
      body.currency = currency.value;
      summary += " · " + formatAmount(body.amount) + " " + body.currency;
    }
    if (entry) {
      body.entry = entry.id;
      summary += " · №" + entry.id + " · " + formatAmount(entry.amount) + " " + entry.currency;
    }
    const status = el("p", "", "notice");
    const controls = el("div", undefined, "sheet-actions");
    const back = action(tr("Изменить"), () => showSheet(adminLabels[kind], [form]));
    const confirm = action(tr("Подтвердить"), async () => {
      if (confirm.disabled) return;
      $("#close-sheet").disabled = true;
      confirm.disabled = back.disabled = true;
      try {
        const result = await request("/api/admin/actions", body);
        loadOverview();
        if (sheet.open && controls.isConnected) {
          showSheet(tr("Выполнено"), [el("p", tr("Запись журнала №") + result.id), action(tr("К кошелькам"), adminPanel)]);
        }
      } catch (error) {
        announce(status, error.message, true);
        confirm.disabled = back.disabled = false;
      } finally {
        $("#close-sheet").disabled = false;
      }
    }, "primary");
    controls.append(confirm, back);
    showSheet(adminLabels[kind], [el("p", summary), el("p", body.reason, "muted"), status, controls]);
  };
  showSheet(adminLabels[kind], [form]);
}
