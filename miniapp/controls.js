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
  canvas.setAttribute("aria-label", tr("QR-код адреса RunoWallet"));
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
  box.append(canvas, el("figcaption", "RunoWallet"));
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
      announce(message, tr("QR-код RunoWallet не распознан. Выбери чёткое изображение до 12 МБ."), true);
    } finally {
      input.value = "";
    }
  };
  box.append(input, action(tr("Выбрать QR из фото"), () => input.click(), "primary"), message);
  return box;
}

const adminLabels = {
  // Keep the label readable in audit logs from earlier versions.
  get check_receipt() { return labelFor("Сверка поступления","Receipt review"); },
  get credit() { return tr("Начислить"); },
  get debit() { return tr("Списать"); },
  get reverse() { return tr("Отменить операцию"); },
  get block() { return tr("Заблокировать аккаунт"); },
  get unblock() { return tr("Разблокировать аккаунт"); }
};

function adminTabs(labels, select, selected=0) {
  const tabs=el("div",undefined,"admin-tabs");
  labels.forEach((label,index)=>{
    const button=action(label,()=>{
      if(button.getAttribute("aria-pressed")==="true")return;
      [...tabs.children].forEach(b=>b.setAttribute("aria-pressed",String(b===button)));
      select(index);
    },"admin-tab");
    button.setAttribute("aria-pressed",String(index===selected));
    tabs.append(button);
  });
  return tabs;
}

function adminSearch(placeholder) {
  const input=el("input",undefined,"admin-search");
  input.type="search";
  input.placeholder=placeholder;
  input.setAttribute("aria-label",placeholder);
  input.autocomplete="off";
  return input;
}

function adminDate(date) {
  return new Date(date).toLocaleString(locale,{day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit"});
}

function telegramCopyButton(handle) {
  const name="@"+handle;
  const button=action("",copy,"admin-copy");
  const caption=el("span",name);
  button.append(glyph("copy"),caption);
  button.setAttribute("aria-label",labelFor("Скопировать Telegram ","Copy Telegram ")+name);
  button.setAttribute("aria-live","polite");
  button.title="Telegram "+name;
  let reset;
  async function copy() {
    clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(name);
      caption.textContent=labelFor("Скопировано","Copied");
      button.classList.add("copied");
    } catch {
      // Some WebViews deny clipboard access. Offer selectable text instead.
      if (!button.isConnected) return;
      const field=el("input",undefined,"admin-handle");
      field.readOnly=true;
      field.value=name;
      field.setAttribute("aria-label",labelFor("Скопируйте Telegram-юзернейм","Copy Telegram username"));
      field.onblur=()=>field.replaceWith(button);
      button.replaceWith(field);
      field.focus();
      field.select();
    }
    reset=setTimeout(()=>{
      caption.textContent=name;
      button.classList.remove("copied");
    },1600);
  }
  return button;
}

function adminRefresh(reload) {
  const button=action("",()=>reload(),"admin-refresh secondary");
  button.setAttribute("aria-live","polite");
  const label=labelFor("Обновить","Refresh");
  function state(loading,success=false) {
    button.disabled=loading;
    button.textContent=loading ? tr("Загружаем…") : label;
    if(success) {
      const time=new Date().toTimeString().slice(0,8);
      button.textContent+=" · "+labelFor("Данные на ","As of ")+time;
    }
  }
  return {button,state};
}

async function adminPanel(saved={}) {
  const title=tr("Админ-панель");
  const status=el("p",tr("Загружаем кошельки…"),"notice");
  showSheet(title,[status]);
  try {
    const result=await request("/api/admin/wallets");
    if(!sheet.open || !status.isConnected)return;
    const mine=result.wallets.filter(w=>w.telegram_id===result.owner);
    const count=new Set(result.wallets.map(w=>w.telegram_id)).size;
    const totals=Object.entries(result.totals).map(([c,v])=>formatAmount(v)+" "+c);
    const balance=el("details",undefined,"admin-summary");
    balance.append(el("summary",labelFor("Аккаунты","Accounts")+" "+count+"   ·   "+labelFor("Кошельки","Wallets")+" "+result.wallets.length),
      el("p",tr("Мои кошельки · ")+mine.length+" · "+(balancesHidden?"•••":totals.join(" · ")||tr("Нулевой баланс"))));
    const search=adminSearch(tr("Имя, адрес или Telegram ID"));
    search.value=saved.query||"";
    const list=el("div",undefined,"admin-list");
    const more=action(tr("Показать ещё"),()=>{limit+=40;filter();});
    let limit=saved.limit||40, scope=saved.scope||0;
    const scopes=adminTabs([labelFor("Все","All"),labelFor("Мои","Mine"),labelFor("Блокировки","Blocked")],i=>{scope=i;limit=40;filter();},scope);
    scopes.className="admin-scopes";
    function filter(){
      const term=search.value.trim().replace(/^@/,"").toLowerCase();
      const matches=(scope===1?mine:result.wallets).filter(w=>
        (scope!==2||w.blocked)&&[w.username,w.handle||"",w.address,String(w.telegram_id)].some(v=>v.toLowerCase().includes(term)));
      list.replaceChildren();
      for(const wallet of matches.slice(0,limit)){
        const row=action("",()=>{
          const position={query:search.value,scope,limit,scroll:sheetContent.scrollTop};
          adminWallet(wallet,result.owner,()=>adminPanel(position));
        },"admin-row");
        row.append(el("strong","@"+wallet.username),el("small","ID "+wallet.telegram_id));
        if(wallet.blocked)row.classList.add("blocked");
        const entry=el("div",undefined,"admin-account");
        entry.append(row);
        if(wallet.handle)entry.append(telegramCopyButton(wallet.handle));
        list.append(entry);
      }
      more.hidden=matches.length<=limit;
      if(!matches.length)list.append(el("p",tr("Кошельки не найдены."),"muted"));
    }
    search.oninput=()=>{limit=40;filter();};
    filter();
    const tabs=adminTabs([labelFor("Кошельки","Wallets"),labelFor("Журнал","Journal"),labelFor("Заявки","Requests")],i=>{
      if(i===1)adminJournal(result.wallets,tabs);
      else if(i===2)reviewAdmin(tabs);
      else showWallets();
    });
    const refresh=adminRefresh(()=>adminPanel({query:search.value,scope,limit,scroll:sheetContent.scrollTop}));
    refresh.state(false,true);
    function showWallets(){
      showSheet(title,[tabs,refresh.button,balance,search,scopes,list,more]);
      sheetContent.scrollTop=saved.scroll||0;
    }
    showWallets();
  } catch(error) {
    if(status.isConnected)recovery(status,error.message,()=>adminPanel(saved));
  }
}

function reviewAdmin(tabs){
  const search=adminSearch(labelFor("Имя или номер заявки","Name or request number"));
  const filter=el("select");
  filter.setAttribute("aria-label",labelFor("Статус","Status"));
  filter.append(new Option(labelFor("Все статусы","All statuses"),""),...[0,1,2,3].map(n=>new Option(reviewStage(n).textContent,n)));
  const list=el("div",undefined,"admin-reviews");
  const hint=el("p",labelFor("Завершение рассмотрения не подтверждает выплату.","Closing a review does not confirm payment."),"muted small");
  const status=el("p","","notice");
  let rows=[];
  function render(){
    list.replaceChildren();
    const term=search.value.trim().replace(/^[@#]/,"").toLowerCase();
    for(const r of rows){
      if(filter.value!=="" && Number(filter.value)!==r.state)continue;
      if(!r.username.toLowerCase().includes(term)&&!String(r.id).includes(term)&&!String(r.telegram_id).includes(term))continue;
      const item=el("details"), summary=el("summary");
      const date=adminDate(r.created.replace(" ","T")+"Z");
      summary.append(el("strong","#"+r.id+" · @"+r.username),reviewStage(r.state),el("small",date+" · "+reviewText(r)));
      item.append(summary,el("p","Telegram ID "+r.telegram_id,"muted small"));
      if(r.kind==="sbp" && r.phone)item.append(el("p",labelFor("Телефон","Phone")+" · "+r.phone));
      if(r.state<2)item.append(action(labelFor("Отклонить","Reject"),()=>{
        if(window.confirm(labelFor("Отклонить заявку №","Reject request #")+r.id+"?"))load({id:r.id,state:r.state,reject:true});
      }));
      if(r.state<2)item.append(action(r.state?labelFor("Завершить рассмотрение","Finish review"):labelFor("Взять в работу","Start review"),
        ()=>load({id:r.id,state:r.state})));
      list.append(item);
    }
    if(!list.childElementCount)list.append(el("p",labelFor("Нет заявок","No requests"),"muted"));
  }
  const refresh=adminRefresh(()=>load());
  async function load(body){
    if(list.inert)return;
    list.inert=true;
    refresh.state(true);
    announce(status,tr("Загружаем…"));
    try{
      rows=await request("/api/admin/reviews",body);
      if(body)loadOverview(true);
      announce(status,"");
      render();
      refresh.state(false,true);
    }catch(error){refresh.state(false);announce(status,error.message,true);}
    finally{list.inert=false;}
  }
  filter.onchange=search.oninput=render;
  showSheet(tr("Админ-панель"),[tabs,refresh.button,search,filter,hint,status,list]);
  load();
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

function adminJournal(allWallets, tabs) {
  const form = el("form", undefined, "journal-form");
  const list = el("div", undefined, "sheet-list");
  const status = el("p", "", "notice");
  const more = action(tr("Показать ещё"), () => load(false));
  list.classList.add("journal-list");
  const filtersBox = el("details");
  filtersBox.append(el("summary",isEnglish ? "Filters" : "Фильтры"),form);
  const refresh=adminRefresh(()=>load(true));
  const content = [tabs,refresh.button,filtersBox,list,status,more];
  const title = tr("Админ-панель");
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
  field("select","wallet",tr("Все кошельки"),allWallets.map(w=>[w.address,"@"+w.username]));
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
    if(first) refresh.state(true);
    more.hidden = true;
    announce(status,tr("Загружаем операции…"));
    try {
      const page = await request("/api/admin/journal",{...filters,before:cursor,all_wallets:true});
      if (current !== version) return;
      for (const entry of page.items) list.append(journalRow(entry,()=>details(entry.id)));
      if(first) refresh.state(false,true);
      cursor = page.next;
      more.hidden = !cursor;
      announce(status,list.children.length ? "" : tr("Операций не найдено."));
    } catch (error) {
      if (first && current === version) refresh.state(false);
      if (current === version) recovery(status,error.message,()=>load(first));
    }
  }
  async function details(id) {
    const scroll = sheetContent.scrollTop;
    const back = action("‹  "+tr("К журналу"),()=>{
      showSheet(title,content);
      sheetContent.scrollTop = scroll;
    },"admin-back");
    const box = el("div",undefined,"sheet-list");
    showSheet(tr("Операция №")+id,[back,box]);
    announce(box,tr("Загружаем…"));
    try {
      const {items:[entry]} = await request("/api/admin/journal",{id,all_wallets:true});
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

}

async function adminWallet(wallet, owner, backToList) {
  const status = el("p", tr("Загружаем операции…"), "notice");
  showSheet("@" + wallet.username, [status]);
  try {
    const info = await request("/api/admin/wallets/" + encodeURIComponent(wallet.address));
    if (!sheet.open || !status.isConnected) return;
    const box = el("div", undefined, "sheet-list");
    box.classList.add("admin-detail");
    const back=action("‹  "+tr("Все кошельки"),backToList,"admin-back");
    const identity=el("details",undefined,"admin-summary");
    identity.append(el("summary","Telegram ID "+wallet.telegram_id),el("code",wallet.address));
    box.append(back,identity);
    if(wallet.handle)box.append(telegramCopyButton(wallet.handle));
    const balances = Object.entries(info.balances).map(([code, value]) => formatAmount(value) + " " + code);
    box.append(el("p",balancesHidden?"•••":balances.join(" · ") || tr("Нулевой баланс"),"admin-amounts"));
    function manage(kind, operation) {
      adminForm(wallet, owner, kind, operation, backToList);
    }
    const tools=el("div",undefined,"admin-actions");
    tools.append(action(tr("Начислить"),()=>manage("credit"),"primary"),action(tr("Списать"),()=>manage("debit")));
    box.append(tools);
    if(owner!==wallet.telegram_id){
      const kind=wallet.blocked?"unblock":"block";
      box.append(action(adminLabels[kind],()=>manage(kind),"admin-restrict"));
    }
    const history=el("div",undefined,"admin-reviews");
    const audit=el("div",undefined,"admin-reviews");
    audit.hidden=true;
    const switcher=adminTabs([labelFor("Операции","Operations"),labelFor("Действия","Audit log")],i=>{
      history.hidden=i!==0;
      audit.hidden=i!==1;
    });
    box.append(switcher,history,audit);
    for (const entry of info.history) {
      const item = el("details");
      const parties = (entry.from ? "@" + entry.from : tr("Начисление")) + " → " +
        (entry.to ? "@" + entry.to : tr("Списание"));
      const summary=el("summary");
      summary.append(el("strong","№"+entry.id+" · "+formatAmount(entry.amount)+" "+entry.currency),
        el("small",adminDate(entry.created_at)),el("small",parties));
      item.append(summary);
      if (entry.reason) item.append(el("p", entry.reason));
      if (entry.reversed || entry.reverses) {
        item.append(el("p", entry.reversed ? tr("Отменена") : tr("Отмена №") + entry.reverses));
      } else item.append(action(tr("Отменить операцию"), () => manage("reverse", entry)));
      history.append(item);
    }
    if (!info.history.length) history.append(el("p", tr("Операций пока нет."), "muted"));
    if (!info.audit.length) audit.append(el("p", tr("Операций пока нет."), "muted"));
    for (const entry of info.audit) {
      const item = el("div", undefined, "audit-item");
      item.append(el("strong", adminLabels[entry.action] + (entry.entry ? " · №" + entry.entry : "")),
        el("p", entry.reason), el("small", new Date(entry.created_at).toLocaleString(locale)));
      audit.append(item);
    }
    showSheet("@" + wallet.username, [box]);
  } catch (error) {
    announce(status, error.message, true);
  }
}

function adminForm(wallet, owner, kind, entry, backToList) {
  const form = el("form", undefined, "sheet-list");
  const accountAction = kind === "block" || kind === "unblock";
  const subject = accountAction ? tr("Все кошельки Telegram ID ") + wallet.telegram_id : "@" + wallet.username+" · ID "+wallet.telegram_id;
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
  form.append(submit, action(tr("Назад"), () => adminWallet(wallet, owner, backToList)));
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
          showSheet(tr("Выполнено"), [el("p", tr("Запись журнала №") + result.id), action(tr("К кошелькам"), backToList)]);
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
