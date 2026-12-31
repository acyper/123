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

function highlightMatch(node,value,term){
  const text=String(value);
  const i=term?text.toLowerCase().indexOf(term):-1;
  if(i<0)node.textContent=text;
  else node.replaceChildren(text.slice(0,i),el("mark",text.slice(i,i+term.length)),text.slice(i+term.length));
  return node;
}

function telegramCopyButton(handle,term="") {
  const name="@"+handle;
  const button=action("",copy,"admin-copy");
  const caption=highlightMatch(el("span"),name,term);
  button.append(glyph("copy"),caption);
  button.setAttribute("aria-label",labelFor("Скопировать Telegram ","Copy Telegram ")+name);
  button.setAttribute("aria-live","polite");
  button.title="Telegram "+name;
  let reset;
  async function copy() {
    clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(name);
      toast(labelFor("Юзернейм скопирован","Username copied"));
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
      highlightMatch(caption,name,term);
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
        const field=term && wallet.address.toLowerCase().includes(term) && !String(wallet.telegram_id).includes(term)
          ? wallet.address : "ID "+wallet.telegram_id;
        row.append(highlightMatch(el("strong"),"@"+wallet.username,term),highlightMatch(el("small"),field,term));
        if(wallet.blocked)row.classList.add("blocked");
        const entry=el("div",undefined,"admin-account");
        entry.append(row);
        if(wallet.handle)entry.append(telegramCopyButton(wallet.handle,term));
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
    const badge=el("span","","request-count");
    badge.hidden=true;
    tabs.lastChild.append(badge);
    tabs.updateCount=rows=>{
      const count=rows.filter(r=>r.state===0).length;
      badge.hidden=!count;
      badge.textContent=String(count);
      badge.title=labelFor("Новые заявки","New requests");
    };
    request("/api/admin/reviews").then(rows=>{
      if(!tabs.reviewsOpened)tabs.updateCount(rows);
    }).catch(()=>{});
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
  tabs.reviewsOpened=true;
  const methods={sbp:"СБП",card:labelFor("Карты","Cards"),stars:"Stars",external:labelFor("Внешние","External")};
  let stage=-1,method="";
  const filters=adminTabs([labelFor("Все","All"),labelFor("Новые","New"),labelFor("В работе","Active"),
    labelFor("Закрыты","Closed"),labelFor("Отклонены","Rejected")],i=>{stage=i-1;render();});
  filters.className="review-filters";
  const methodBar=adminTabs([labelFor("Все","All"),...Object.values(methods)],i=>{
    method=Object.keys(methods)[i-1]||"";
    render();
  });
  methodBar.className="review-filters methods";
  methodBar.setAttribute("role","group");
  methodBar.setAttribute("aria-label",labelFor("Способ вывода","Withdrawal method"));
  const list=el("div",undefined,"admin-reviews");
  const hint=el("p",labelFor("Завершение рассмотрения не подтверждает выплату.","Closing a review does not confirm payment."),"muted small");
  const status=el("p","","notice");
  let rows=[];
  function render(){
    list.replaceChildren();
    const term=search.value.trim().replace(/^[@#]/,"").toLowerCase();
    for(const r of rows){
      if(stage!==-1 && stage!==r.state || method && method!==r.kind)continue;
      if(!r.username.toLowerCase().includes(term)&&!String(r.id).includes(term)&&!String(r.telegram_id).includes(term))continue;
      const item=el("details"), summary=el("summary");
      const date=adminDate(reviewTime(r.created));
      summary.append(el("strong","#"+r.id+" · @"+r.username),reviewStage(r.state),el("small",date+" · "+reviewText(r)));
      item.append(summary,copyField(labelFor("Номер заявки","Request ID"),r.id),copyField("Telegram ID",r.telegram_id),copyField(labelFor("Кошелёк","Wallet"),"@"+r.username));
      const times=el("div",undefined,"review-times");
      for(const [stamp,label] of [[r.created,labelFor("Создана","Created")],[r.updated_at||r.updated,labelFor("Обновлена","Updated")]]){
        if(!stamp)continue;
        const t=reviewTime(stamp);
        if(Number.isNaN(t.getTime()))continue;
        const line=el("p",label+" · "+t.toLocaleString(locale));
        const minutes=Math.floor((t-Date.now())/60000);
        const unit=Math.abs(minutes)>=1440?"day":Math.abs(minutes)>=60?"hour":"minute";
        const scale={day:1440,hour:60,minute:1}[unit];
        line.append(el("small",new Intl.RelativeTimeFormat(locale,{numeric:"auto"}).format(Math.trunc(minutes/scale),unit)));
        times.append(line);
      }
      item.append(times);
      if(r.kind==="sbp" && r.phone)item.append(copyField(labelFor("Телефон","Phone"),r.phone));
      if(r.kind==="external" && r.destination)item.append(copyField(labelFor("Адрес","Address"),r.destination));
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
      tabs.updateCount(rows);
      filters.children[1].textContent=labelFor("Новые","New")+" "+rows.filter(r=>r.state===0).length;
      if(body)toast(labelFor("Статус обновлён","Status updated"));
      if(body)loadOverview(true);
      announce(status,"");
      render();
      refresh.state(false,true);
    }catch(error){refresh.state(false);announce(status,error.message,true);}
    finally{list.inert=false;}
  }
  search.oninput=render;
  showSheet(tr("Админ-панель"),[tabs,refresh.button,search,filters,methodBar,hint,status,list]);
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
      box.replaceChildren(copyField(labelFor("ID операции","Transaction ID"),entry.id),el("strong",journalKinds[entry.kind]+" · "+formatAmount(entry.amount)+" "+entry.currency),
        el("small",new Date(entry.created_at).toLocaleString(locale)+" · "+Intl.DateTimeFormat().resolvedOptions().timeZone,"muted"));
      for (const [side,label,name] of [["source",tr("Отправитель"),entry.from],["recipient",tr("Получатель"),entry.to]]) {
        if (!entry[side]) continue;
        box.append(copyField(label,"@"+name),copyField(labelFor("Адрес","Address"),entry[side]),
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
    identity.append(el("summary",labelFor("Реквизиты","Identifiers")+" · "+wallet.telegram_id),
      copyField("Telegram ID",wallet.telegram_id),copyField(labelFor("Кошелёк","Wallet"),"@"+wallet.username),
      copyField(labelFor("Адрес","Address"),wallet.address));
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
      if(entry.id!=null)item.append(copyField(labelFor("ID операции","Transaction ID"),entry.id));
      summary.append(el("strong","№"+entry.id+" · "+formatAmount(entry.amount)+" "+entry.currency),
        el("small",adminDate(entry.created_at)),el("small",parties));
      item.prepend(summary);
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

// Timeline filters operate on the loaded rows, without mixing monetary units.
let historyOptions={};
let historySource=[];
const historyLabels={
  in:["Входящие","Incoming"],out:["Исходящие","Outgoing"],swap:["Обмен","Swap"],
  reverse:["Отмены","Reversals"],review:["Заявки","Requests"],transfer:["Перевод","Transfer"],
  new:["Новые","New"],processing:["В обработке","Processing"],pending:["Ожидают","Pending"],
  reviewed:["Рассмотрены","Reviewed"],rejected:["Отклонены","Rejected"],cancelled:["Отменены","Cancelled"],
  done:["Проведены","Posted"],failed:["Не отправлены","Not sent"],paid:["Выплачены","Paid"],confirmed:["Подтверждены","Confirmed"]
};
function matchesHistory(row){
  const m=row.meta;
  const f=historyOptions;
  if(!m)return true;
  if(f.kind && m.kind!==f.kind || f.status && m.status!==f.status)return false;
  const time=Number(row.dataset.time);
  if(f.from && time<new Date(f.from+"T00:00:00").getTime())return false;
  if(f.to && time>new Date(f.to+"T23:59:59.999").getTime())return false;
  if(f.currency && f.currency!==m.currency && f.currency!==m.target)return false;
  if(!f.min && !f.max)return true;
  const amount=comparableAmount(String(f.currency && f.currency===m.target?m.received:m.amount));
  return (!f.min || amount>=comparableAmount(f.min)) && (!f.max || amount<=comparableAmount(f.max));
}

function setupHistoryFilters(){
  const bar=$("#history-tools");
  for(const key of ["","in","out"]){
    const button=action(key?labelFor(...historyLabels[key]):labelFor("Все","All"),()=>{
      historyOptions=key?{...historyOptions,kind:key}:{};
      drawHistory();
    },"filter-chip");
    button.dataset.kind=key;
    bar.append(button);
  }
  const filters=action("",historySheet,"filter-chip filter-more");
  filters.title=labelFor("Фильтры","Filters");
  filters.setAttribute("aria-label",filters.title);
  filters.append(glyph("settings"),el("span"));
  bar.append(filters);
}
function refreshHistoryControls(items){
  historySource=items.map(i=>i.meta).filter(Boolean);
  const count=Object.values(historyOptions).filter(Boolean).length;
  for(const b of document.querySelectorAll("#history-tools [data-kind]")){
    b.setAttribute("aria-pressed",String(b.dataset.kind?b.dataset.kind===historyOptions.kind:!count));
  }
  const more=$("#history-tools .filter-more");
  more.setAttribute("aria-pressed",String(count>0));
  more.lastChild.textContent=count?String(count):"";
}
function historyChoice(form,key,title,values){
  const currency=key==="currency";
  const icons={in:"in",out:"out",review:"withdraw",swap:"swap",reverse:"history",transfer:"wallet",
    new:"star",processing:"clock",pending:"clock",failed:"declined",rejected:"declined",cancelled:"history",
    done:"complete",paid:"complete",confirmed:"complete",reviewed:"eye"};
  const items=[...new Set(["",...values,historyOptions[key]])].filter(code=>code!=null).map(code=>{
    const token=currency && Object.hasOwn(tokens,code);
    return {
      code,label:!code?labelFor("Все","All"):historyLabels[code]?labelFor(...historyLabels[code]):code,
      name:token?tokens[code]:"",
      icon:()=>token?assetLogo(code):glyph(!code?"grid":code==="Stars"?"star":icons[code]||"activity")
    };
  });
  const field=el("div",undefined,"history-choice");
  const input=Object.assign(el("input"),{type:"hidden",name:key});
  const button=action("",()=>openChoicePanel(title,items,input.value,code=>{
    select(code);
    haptic("selection");
  },currency),"choice-trigger");
  button.setAttribute("aria-haspopup","dialog");
  function select(code){
    const option=items.find(item=>item.code===code)||items[0];
    input.value=option.code;
    button.replaceChildren(el("span",option.label),el("i",undefined,"icon i-chevron-down"));
    if(currency && code)button.prepend(option.icon());
    button.setAttribute("aria-label",title+", "+option.label);
    button.classList.toggle("chosen",!!code);
  }
  select(historyOptions[key]||"");
  field.append(el("span",title),button,input);
  form.append(field);
}
function historySheet(){
  const form=el("form",undefined,"history-fields");
  form.autocomplete="off";
  function field(key,title,values,type){
    if(values)return historyChoice(form,key,title,values);
    const label=el("label",title);
    const input=el("input");
    input.name=key;
    input.type=type;
    if(type==="text"){
      input.inputMode="decimal";
      input.placeholder="0,00";
      input.pattern="[0-9]+([.,][0-9]{1,18})?";
      input.maxLength=32;
    }
    input.value=historyOptions[key]||"";
    label.append(input);
    form.append(label);
  }
  field("kind",labelFor("Тип","Type"),["in","out","review","swap","reverse",...historySource.map(m=>m.kind)]);
  field("status",labelFor("Статус","Status"),historySource.map(m=>m.status));
  field("currency",tr("Валюта"),historySource.flatMap(m=>[m.currency,m.target]));
  field("from",labelFor("С даты","From"),null,"date");
  field("to",labelFor("По дату","Through"),null,"date");
  field("min",labelFor("Сумма от","Minimum"),null,"text");
  field("max",labelFor("Сумма до","Maximum"),null,"text");
  const error=el("p","","notice");
  const apply=el("button",labelFor("Применить","Apply"),"primary");
  apply.type="submit";
  function finish(options){
    historyOptions=options;
    drawHistory();
    sheet.close();
    window.scrollTo(0,0);
  }
  form.append(error,action(tr("Сбросить"),()=>finish({})),apply);
  form.onsubmit=e=>{
    e.preventDefault();
    const f=Object.fromEntries(new FormData(form));
    f.min=f.min.replace(",",".");
    f.max=f.max.replace(",",".");
    if((f.from && f.to && f.from>f.to) || (f.min && f.max && comparableAmount(f.min)>comparableAmount(f.max))){
      announce(error,labelFor("Проверьте границы диапазона","Check the range"),true);
      return;
    }
    finish(f);
  };
  showSheet(labelFor("Фильтры истории","History filters"),[form]);
}
function monthSummary({section,date,items}){
  const month=date.toLocaleDateString(locale,{month:"long",year:"numeric"});
  const totals=new Map();
  function add(code,amount,direction){
    if(!code || !direction || !/^\d+(\.\d{1,18})?$/.test(String(amount)))return;
    if(historyOptions.currency && historyOptions.currency!==code)return;
    if(!totals.has(code))totals.set(code,{in:0n,out:0n});
    totals.get(code)[direction]+=comparableAmount(String(amount));
  }
  for(const {meta:m} of items){
    if(!m?.direction)continue;
    add(m.currency,m.amount,m.direction);
    if(m.kind==="swap")add(m.target,m.received,"in");
  }
  const details=el("details");
  details.dataset.month=month;
  const heading=el("summary");
  heading.append(el("strong",month),el("small",labelFor("Итоги","Totals")));
  details.append(heading);
  const hint=el("small",labelFor("По показанным операциям, без заявок и отмен","Shown transactions, excluding requests and reversals"));
  details.append(hint);
  const amount=n=>balancesHidden?"•••":formatAmount((n/10n**18n)+"."+String(n%10n**18n).padStart(18,"0"));
  for(const [code,values] of totals){
    const line=el("div");
    line.append(el("b",code),el("span",values.in?"+"+amount(values.in):"—"),el("span",values.out?"−"+amount(values.out):"—"));
    details.append(line);
  }
  if(!totals.size)hint.textContent=labelFor("Нет проведённых операций для подсчёта","No posted transactions to total");
  section.append(details);
}

function copyField(label,value){
  const raw=String(value);
  const row=action("",async()=>{
    try{
      await navigator.clipboard.writeText(raw);
      toast(labelFor("Скопировано","Copied"));
    }catch{
      const input=Object.assign(el("input"),{value:raw,readOnly:true});
      input.setAttribute("aria-label",label);
      row.replaceWith(input);
      input.onblur=()=>input.replaceWith(row);
      input.focus();
      input.select();
    }
  },"copy-field");
  row.append(el("small",label),el("b",raw),glyph("copy"));
  row.title=labelFor("Скопировать","Copy");
  return row;
}
function finishReceipt(box,title,id,label=labelFor("ID операции","Transaction ID")){
  box.classList.add("wallet-receipt");
  const head=el("header");
  const logo=$(".brand svg").cloneNode(true);
  head.append(logo,el("b","RunoWallet"),el("small",labelFor("Детали операции","Details")));
  box.prepend(head);
  if(id!=null && id!=="")box.append(copyField(label,id));
  const footer=el("footer",title);
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  if(zone)footer.append(el("span",zone.replaceAll("_"," ")));
  box.append(footer);
}

function reviewTime(value){
  if(typeof value==="number")return new Date(value<1e12?value*1000:value);
  const text=String(value).replace(" ","T");
  return new Date(/Z$|[+-]\d\d:\d\d$/.test(text)?text:text+"Z");
}
