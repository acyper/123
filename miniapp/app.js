const UI_VERSION = "21";
const telegram = window.Telegram?.WebApp;
telegram?.ready();
telegram?.expand();

const $ = (selector) => document.querySelector(selector);
const tokens = {
  GRAM: "Gram", USDT: "Tether",
  get RUB() { return tr("Рубль"); }, get UAH() { return tr("Гривна"); },
  BTC: "Bitcoin", ETH: "Ethereum",
  SOL: "Solana", XRP: "XRP",
  BNB: "BNB", USDC: "USD Coin",
  LTC: "Litecoin", DOGE: "Dogecoin",
  TRX: "TRON", ADA: "Cardano",
};
const notice = $("#status");
const registration = $("#create");
const registrationButton = registration.querySelector('[type="submit"]');
const createDialog = $("#new-wallet");
const welcome = $("#welcome");
const navButtons = [...document.querySelectorAll("[data-screen]")];
const sheet = $("#sheet");
const sheetContent = $("#sheet-content");
const search = $("#token-search");
const balanceButton = $("#visibility");
let wallets = [];
let active;
let data;
let supportUrl = "";
let productionUI;
let overviewVersion = 0;
let balancesHidden = false;
let sortByBalance = false;

function el(tag, text, className) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}

function action(text, callback, className = "secondary") {
  const button = el("button", text, className);
  button.type = "button";
  button.addEventListener("click", callback);
  return button;
}

function announce(element, text, isError = false) {
  element.textContent = text;
  element.dataset.error = String(isError);
}

async function request(path, body, {retry=true}={}) {
  const headers = walletSession ? {"X-Wallet-Session":walletSession} : {};
  if (telegram?.initData) headers["X-Telegram-Init-Data"] = telegram.initData;
  const options = { headers };
  if (body !== undefined) {
    options.method = "POST";
    options.body = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
  }
  // Only retry reads. A transfer might have succeeded before the connection broke.
  let response;
  for (let attempt = 0; attempt < (body === undefined && retry ? 3 : 1); attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 650 * attempt));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), path==="/api/transfers/preview" ? 15000 : 12000);
    try {
      response = await fetch(path, {...options, signal: controller.signal});
      if (![502,503,504].includes(response.status)) break;
    } catch {
      response = undefined;
    } finally { clearTimeout(timeout); }
  }
  if (!response) throw new Error(body === undefined
    ? tr("Нет связи с сервером. Если ошибка повторится, открой кошелёк заново через бота.")
    : tr("Ответ не получен. Проверь результат операции перед повтором."));
  const payload = await response.json().catch(() => null);
  if (walletSession && ([401,423].includes(response.status) || (path==="/api/wallets" && response.status===403))) {
    lockNow();
  }
  if (!response.ok || payload === null) {
    throw Object.assign(new Error(tr(payload?.error) || tr("Сервер не ответил. Попробуй ещё раз.")),{code:payload?.code});
  }
  return payload;
}

function formatAmount(amount) {
  if (amount === undefined) return "—";
  const raw=String(amount);
  if(!/^-?\d+(?:\.\d*)?$/.test(raw))return "—";
  const [integer, decimals=""]=raw.replace(/^-/,"").split(".");
  const parts=decimals.padEnd(3,"0");
  const units=BigInt(integer)*100n+BigInt(parts.slice(0,2));
  const sign=raw.startsWith("-")?"−":"";
  if(!units && /[1-9]/.test(decimals))return sign+"< "+(isEnglish?"0.01":"0,01");
  const cents=units+BigInt(parts[2]>="5");
  const whole=sign+String(cents/100n);
  const fraction=String(cents%100n).padStart(2,"0").replace(/0+$/,"");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, "\u202f");
  return fraction ? grouped + (isEnglish ? "." : ",") + fraction : grouped;
}

function comparableAmount(amount = "0") {
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(whole + fraction.padEnd(18, "0"));
}

function shortAddress(address) {
  return address.slice(0, 7) + "…" + address.slice(-5);
}

function showScreen(name) {
  if(active && notice.textContent===tr("Перевод выполнен."))announce(notice,"");
  const previous=navButtons.findIndex(b=>b.hasAttribute("aria-current"));
  const next=navButtons.findIndex(b=>b.dataset.screen===name);
  for (const button of navButtons) {
    const current = button.dataset.screen === name;
    $("#screen-" + button.dataset.screen).hidden = !current;
    if (current) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  if(next!==previous) haptic("selection");
  if(next!==previous && !reducedMotion.matches){
    const target=$("#screen-"+name);
    target.getAnimations().forEach(a=>a.cancel());
    target.animate([{opacity:.3,transform:"translateX("+Math.sign(next-previous)*16+"px)"},{opacity:1,transform:"none"}],
      {duration:255,easing:"cubic-bezier(.18,.8,.25,1)"});
  }
  window.scrollTo(0, 0);
}

const fiatCodes = new Set(["RUB","UAH"]);
const prices = {};
let priceRequest;
let pricesReady = false;

function validQuote(rate) {
  const age=Date.now()/1000-rate?.time;
  return Number.isFinite(rate?.time) && age>=-60 && age<3600 && typeof rate?.price==="string" &&
    /^\d{1,13}(?:\.\d{1,18})?$/.test(rate.price) && Number(rate.price)>0;
}

function mergeQuotes(batch){
  for(const code of [...Object.keys(tokens),"EUR","GBP","CNY"]){
    const value=batch?.[code];
    if(!validQuote(value) || (validQuote(prices[code]) && prices[code].time>value.time))continue;
    prices[code]=value;
  }
}
try{mergeQuotes(JSON.parse(preference("quotes","{}")));}catch{}

function updatePrices() {
  if(document.hidden)return Promise.resolve(false);
  return priceRequest ??= fetchPrices().finally(()=>{priceRequest=undefined;});
}

async function fetchPrices() {
  try {
    const batch = await request("/api/prices");
    mergeQuotes(batch);
    saveMarketSnapshot(batch);
    remember("quotes",JSON.stringify(prices));
    return true;
  } catch {
    // A partial response or timeout must not erase recent quotes.
  } finally {
    pricesReady=true;
    if(active)drawBalances();
    if(sheet.open)sheetContent.firstElementChild?.refreshRates?.();
  }
}

function quote(code) {
  return validQuote(prices[code]) ? prices[code] : null;
}

function rateNumber(n){
  return n.toLocaleString(locale,{minimumFractionDigits:2,maximumFractionDigits:n<1?6:2});
}

function unitPrice(code, base = "USD") {
  const price=quote(code);
  if(price && base==="USD" && Number(price.price)<1)return "$"+rateNumber(Number(price.price));
  return dollars(usdValue(code,"1"),base);
}

// Both factors use 18 decimal places. Round only after summing the portfolio.
function usdValue(code, amount) {
  if (amount === undefined) return null;
  const units = comparableAmount(amount);
  if (!units) return 0n;
  const rate = quote(code);
  return rate ? units * comparableAmount(rate.price) : null;
}

const denomination = $("#denomination");
denomination.value = preference("currency","USD");
if (!denomination.value) denomination.value = "USD";
denomination.onchange = () => {
  remember("currency",denomination.value);
  syncChoices();
  drawBalances();
  animateBalance();
};

function dollars(value, currency = "USD") {
  if (value === null) return pricesReady ? tr("Нет курса") : "…";
  const rate = currency === "USD" ? 10n**18n : comparableAmount(quote(currency)?.price);
  if (value && !rate) return pricesReady ? tr("Нет курса") : "…";
  const divisor = (rate || 1n) * 10n**16n;
  const cents = (value + divisor/2n) / divisor;
  const tiny = value>0n && value<divisor;
  const amount = formatAmount(String(cents / 100n)) + (isEnglish ? "." : ",") +
    String(tiny ? 1n : cents % 100n).padStart(2,"0");
  const symbol = {USD:"$",EUR:"€",RUB:"₽",UAH:"₴",GBP:"£",CNY:"¥"}[currency];
  return (tiny ? "< " : "") + (["RUB","UAH"].includes(currency) ? amount+" "+symbol : symbol+amount);
}

function assetLogo(currency) {
  if (currency === "RUB") return Object.assign(el("img",undefined,"token-logo"),{alt:"",src:"/tokens/RUB.svg"});
  if (currency === "UAH") return el("span","₴","fiat-uah");
  return Object.assign(el("img",undefined,"token-logo"),{alt:"",src:"/tokens/"+currency+".png?v=2"});
}

function fiatPrice(code){
  const rate=quote(code);
  if(!rate)return pricesReady?tr("Нет курса"):"…";
  return "1 USD = "+rateNumber(1/Number(rate.price))+" "+(code==="RUB"?"₽":"₴");
}

function fiatSheet(code){
  const box=el("section",undefined,"fx-panel");
  const head=el("div",undefined,"fx-heading");
  const rate=el("strong"), stamp=el("small");
  head.append(assetLogo(code),rate);
  const input=Object.assign(el("input"),{value:"1",inputMode:"decimal",maxLength:14,autocomplete:"off"});
  const output=el("output"), from=el("span"), to=el("span");
  const source=el("label"), target=el("div");
  let reverse=false;
  const flip=action("",()=>{reverse=!reverse;render();},"fx-flip");
  flip.setAttribute("aria-label",labelFor("Поменять валюты местами","Reverse currencies"));
  flip.append(glyph("swap"));
  source.append(from,input);
  target.append(to,output);
  const retry=action(tr("Обновить"),()=>updatePrices());
  function render(){
    const q=quote(code);
    rate.textContent=fiatPrice(code);
    stamp.textContent=q?q.source+" · "+new Date(q.time*1000).toLocaleString(locale,{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}):tr("Нет курса");
    from.textContent=reverse?code:"USD";
    to.textContent=reverse?"USD":code;
    input.setAttribute("aria-label",tr("Сумма")+" · "+from.textContent);
    const raw=input.value.trim().replace(",",".");
    const ok=/^\d{1,11}(?:\.\d{0,6})?$/.test(raw);
    input.setAttribute("aria-invalid",String(!!raw&&!ok));
    output.textContent=q&&ok?rateNumber(Number(raw)*(reverse?Number(q.price):1/Number(q.price))):"—";
    retry.hidden=!!q;
  }
  input.oninput=box.refreshRates=render;
  box.append(head,stamp,source,flip,target,retry);
  render();
  showSheet(tokens[code],[box]);
}

function showRates() {
  const list = el("div", undefined, "sheet-list");
  list.refreshRates=()=>{
    list.replaceChildren();
    for (const code of Object.keys(tokens)) {
      const rate = quote(code);
      const item = action("",()=>marketSheet(code,data?.balances[code],assetLogo(code)),"rate-row");
      const label = el("span",code);
      if(!fiatCodes.has(code))label.classList.add("rate-crypto");
      label.append(el("small",tokens[code]));
      const value = el("span",fiatCodes.has(code)?fiatPrice(code):unitPrice(code));
      if (rate) value.append(el("small",rate.source+" · "+new Date(rate.time*1000).toLocaleTimeString(locale,{hour:"2-digit",minute:"2-digit"})));
      item.append(assetLogo(code),label,value);
      list.append(item);
    }
  };
  list.refreshRates();
  showSheet(tr("Курсы валют"),[list]);
}

// Only fetch history for visible rows. Reuse it across redraws and avoid
// queuing requests for tokens the user scrolled past.
const previews = new Map();
const visibleCharts = new Set();
let activeCharts = 0;
const previewObserver = typeof IntersectionObserver === "function" && new IntersectionObserver(entries=>{
  for(const entry of entries){
    if(entry.isIntersecting && entry.target.isConnected)visibleCharts.add(entry.target);
    else visibleCharts.delete(entry.target);
  }
  refreshPreviews();
});

function pricePath(points) {
  // Sample actual closes at even intervals, including both endpoints.
  const last=points.length-1, steps=Math.min(60,last);
  if(steps<1)return null;
  const prices=Array.from({length:steps+1},(_,i)=>Number(points[Math.round(i*last/steps)][1]));
  if(!prices.every(p=>Number.isFinite(p)&&p>0))return null;
  const min=Math.min(...prices), range=Math.max(...prices)-min;
  const line=prices.map((p,i)=>{
    const x=1+i*82/(prices.length-1);
    const y=range?27-24*(p-min)/range:15;
    return (i?"L":"M")+x.toFixed(1)+" "+y.toFixed(1);
  }).join("");
  return {line, direction:Math.sign(prices.at(-1)-prices[0])};
}

function refreshPreviews(){
  if(document.hidden)return;
  for(const target of visibleCharts){
    const code=target.dataset.asset;
    const entry=previews.get(code);
    if(entry?.loading)continue;
    if(entry?.expires>Date.now()){
      if(entry.graph && !target.firstChild) {
        const path=document.createElementNS(target.namespaceURI,"path");
        path.setAttribute("d", entry.graph.line);
        target.dataset.direction=entry.graph.direction;
        target.append(path);
        showAssetChange(target,code);
      }
      continue;
    }
    if(activeCharts>=2)continue;
    previews.set(code,{loading:true});
    activeCharts++;
    request("/api/chart/"+code+"/1",undefined,{retry:false})
      .then(({points})=>{
        previews.set(code,{graph:pricePath(points),expires:Date.now()+300000});
        recordChartDay(code,points);
        if(!quote(code) && points.length){
          const [time,price]=points.at(-1);
          mergeQuotes({[code]:{time,price,source:"Kraken"}});
          if(quote(code) && active)drawBalances();
        }
      })
      .catch(()=>previews.set(code,{expires:Date.now()+120000}))
      .finally(()=>{activeCharts--; refreshPreviews();});
  }
}

function tokenRow(currency, amount) {
  const row = el("li", undefined, "token-row");
  const identity = el("div", undefined, "asset-id");
  const icon = assetLogo(currency);
  icon.setAttribute("aria-hidden", "true");
  const labels = el("div", undefined, "asset-text");
  const fiat=fiatCodes.has(currency);
  const title=el("strong",currency,"asset-title");
  if(!fiat)title.classList.add("crypto-title");
  labels.append(title,el("span",fiat?fiatPrice(currency):unitPrice(currency,denomination.value),"asset-label"));
  row.classList.toggle("fiat-row",fiat);
  const longPrice=labels.lastChild.textContent.length>10;
  row.classList.toggle("long-price",longPrice);
  identity.append(icon, labels);
  const equivalent = el("span", balancesHidden ? "•••" : amount === undefined ? (productionUI?"—":"…") :
    dollars(usdValue(currency, amount), denomination.value), "market-trend");
  const money = el("div", undefined, "asset-amount");
  money.append(el("strong", balancesHidden ? "•••" : formatAmount(amount)),equivalent);
  const amountLength=Math.max(money.firstChild.textContent.length, equivalent.textContent.length);
  money.classList.toggle("long",amountLength>10);
  money.classList.toggle("stacked",amountLength>12);
  money.classList.toggle("extra-long",amountLength>16);
  row.append(identity,money);
  if (chartsEnabled || fiat) {
    if(previewObserver && !fiat){
      const graph=document.createElementNS("http://www.w3.org/2000/svg","svg");
      graph.dataset.asset=currency;
      graph.setAttribute("viewBox","0 0 84 30");
      graph.setAttribute("aria-hidden","true");
      graph.setAttribute("preserveAspectRatio","none");
      row.append(graph);
      previewObserver.observe(graph);
    }
    row.tabIndex = 0;
    row.setAttribute("role","button");
    row.setAttribute("aria-label", [(fiat?labelFor("Конвертер ","Converter "):tr("График "))+currency+" · "+tokens[currency], labels.lastChild.textContent,
      money.firstChild.textContent+" "+currency,equivalent.textContent].join(", "));
    row.onclick = () => marketSheet(currency, amount, icon.cloneNode(true));
    row.onkeydown = e => {
      if (["Enter"," "].includes(e.key)) { e.preventDefault(); row.click(); }
    };
  }
  return row;
}

function drawBalances() {
  const values = data?.balances || {};
  const query = search.value.trim().toLocaleLowerCase("ru");
  let currencies = Object.keys(tokens);
  if (sortByBalance) currencies.sort((a, b) => {
    const left = usdValue(a,values[a]) ?? -1n;
    const right = usdValue(b,values[b]) ?? -1n;
    return left === right ? a.localeCompare(b) : left < right ? 1 : -1;
  });
  if (onlyFunded && data) currencies=currencies.filter(code=>Number(values[code])>0);
  currencies = currencies.filter((code) =>
    (code + " " + tokens[code]).toLocaleLowerCase("ru").includes(query));
  if(previewObserver)previewObserver.disconnect();
  visibleCharts.clear();
  const previousFocus=document.activeElement.closest(".token-row")?.querySelector(".asset-title")?.textContent;
  $("#balances").replaceChildren(...currencies.map((code) => tokenRow(code, values[code])));
  if(previousFocus)$("#balances").children[currencies.indexOf(previousFocus)]?.focus({preventScroll:true});
  const empty=$("#empty-assets");
  empty.hidden = currencies.length > 0 || !data;
  if (!empty.hidden) emptyState(empty,query?"search":"wallet",query?tr("Токены не найдены."):labelFor("Нет активов с остатком","No assets with a balance"),
    query?labelFor("Попробуйте другой тикер","Try another ticker"):labelFor("Отключите фильтр, чтобы увидеть все валюты","Turn off the filter to see all currencies"));
  let total = 0n, stale = false;
  const missing = [];
  for (const [code, amount] of Object.entries(values)) {
    const value = usdValue(code, amount);
    if (value === null) missing.push(code);
    else total += value;
    if (value && Date.now()/1000 - quote(code).time > 120) stale = true;
  }
  const number = $("#total");
  const display = productionUI && !data ? "—" :
    productionUI && missing.length ? formatAmount(productionUI.account.available)+" "+productionUI.account.currency :
    !data || (missing.length && !pricesReady) ? "…" :
    missing.length && !total ? tr("Нет курса") : (missing.length ? "≥ " : "") + dollars(total, denomination.value);
  if (denomination.value !== "USD" && total && quote(denomination.value))
    stale ||= Date.now()/1000 - quote(denomination.value).time > 120;
  paintBalance(number,display,total,!missing.length && !stale);
  renderDayChange(values);
  const note=$("#price-status");
  note.textContent=balancesHidden?"":missing.length && pricesReady ?
    tr("Без курса · ")+missing.join(", ") : stale ? tr("Последние доступные цены") : "";
  if(productionUI && !balancesHidden && productionUI.account){
    const a=productionUI.account;
    const available=labelFor("Доступно · ","Available · ")+a.available+" "+a.currency;
    const reserve=Number(a.locked)?labelFor("Резерв ","Reserved ")+a.locked:"";
    note.textContent=[available,reserve,stale?tr("Последние доступные цены"):""].filter(Boolean).join(" · ");
  }
  updateCard();
  $(".transfer-form")?.syncFunds?.();
}

const converting = new Map();
function reviewStage(state){
  return el("b",labelFor(["На рассмотрении","В обработке","Рассмотрено","Отклонено"],["Pending review","In progress","Reviewed","Rejected"])[state],"review-stage stage-"+state);
}
function reviewText(r){
  return [r.kind==="external"?labelFor("Внешний перевод","External transfer"):r.kind==="stars"?"Telegram":r.kind==="card"?labelFor("Карты","Cards"):labelFor("СБП","SBP"),
    balancesHidden?"•••":formatAmount(r.amount)+(r.kind==="stars"?" Stars · ":" ")+r.currency,r.destination].join(" · ");
}
function glyph(name){
  const ns="http://www.w3.org/2000/svg";
  const svg=document.createElementNS(ns,"svg"), use=document.createElementNS(ns,"use");
  svg.setAttribute("viewBox","0 0 24 24");
  svg.setAttribute("class","wallet-glyph");
  svg.setAttribute("aria-hidden","true");
  use.setAttribute("href","#glyph-"+name);
  svg.append(use);
  return svg;
}

function historyEntry({date,title,amount,caption,icon,tone="",open,meta}){
  const row=el("li",undefined,"activity");
  row.dataset.time=date.getTime();
  row.meta=meta;
  const button=action("",open,"activity-open");
  const badge=el("span",undefined,"activity-icon");
  badge.append(glyph(icon));
  const copy=el("span",undefined,"activity-copy");
  const time=el("time",date.toLocaleTimeString(locale,{hour:"2-digit",minute:"2-digit"}));
  time.dateTime=date.toISOString();
  copy.append(el("b",title),time);
  const values=el("span",undefined,"activity-value");
  values.append(el("strong",amount));
  if(caption)values.append(caption);
  button.append(badge,copy,values);
  row.dataset.tone=tone;
  row.append(button);
  return row;
}

function renderTimeline(target,items,progress){
  const source=items;
  items=items.filter(matchesHistory);
  items.sort((a,b)=>Number(b.dataset.time)-Number(a.dataset.time));
  refreshHistoryControls(source);
  const groups=[];
  if(progress)groups.push(el("li",progress,"estimate"));
  const today=new Date(), yesterday=new Date();
  yesterday.setDate(today.getDate()-1);
  let group, last,month;
  const months=new Map();
  for(const item of items){
    const date=new Date(Number(item.dataset.time)), key=date.toDateString();
    const monthKey=date.getFullYear()+"-"+date.getMonth();
    if(month!==monthKey){
      month=monthKey;
      const section=el("li",undefined,"month-heading");
      groups.push(section);
      months.set(month,{section,date,items:[]});
    }
    months.get(month).items.push(item);
    if(key!==last){
      const label=key===today.toDateString()?labelFor("Сегодня","Today"):
        key===yesterday.toDateString()?labelFor("Вчера","Yesterday"):
        date.toLocaleDateString(locale,{day:"numeric",month:"long",year:date.getFullYear()===today.getFullYear()?undefined:"numeric"});
      const day=el("li",undefined,"activity-day");
      group=el("ul",undefined,"activity-group");
      day.append(el("h3",label),group);
      groups.push(day);
      last=key;
    }
    group.append(item);
  }
  for(const bucket of months.values())monthSummary(bucket);
  const expanded=new Set([...target.querySelectorAll(".month-heading details[open]")].map(node=>node.dataset.month));
  target.replaceChildren(...groups);
  for(const node of target.querySelectorAll(".month-heading details"))node.open=expanded.has(node.dataset.month);
  const empty=$("#empty-history");
  empty.hidden=groups.length>0 || !data;
  if(!empty.hidden)emptyState(empty,"history",source.length?labelFor("Нет совпадений","No matches"):labelFor("Операций пока нет","No activity yet"),
    source.length?labelFor("Измените или сбросьте фильтры","Change or clear the filters"):labelFor("Здесь появятся операции и заявки","Transactions and requests will appear here"));
}

function receiptLine(box,label,value){
  const line=el("div");
  line.append(el("small",label),el("b",value));
  box.append(line);
}

function reviewDetail(r,date,title){
  const box=el("div",undefined,"receipt review-receipt");
  const unit=r.kind==="stars"?"Stars":r.currency;
  box.append(el("strong",(balancesHidden?"•••":formatAmount(r.amount))+" "+unit),reviewStage(r.state));
  const fields=[[labelFor("Способ","Method"),title],
    [r.kind==="sbp"?labelFor("Банк","Bank"):r.kind==="card"?labelFor("Регион","Region"):tr("Получатель"),r.destination],
    [labelFor("Дата и время","Date and time"),date.toLocaleString(locale)]];
  for(const [label,value] of fields)receiptLine(box,label,value);
  if(r.phone)receiptLine(box,labelFor("Телефон","Phone"),r.phone);
  finishReceipt(box,title,r.id,labelFor("Номер заявки","Request ID"));
  showSheet(labelFor("Заявка №","Request #")+r.id,[box]);
}

function drawHistory() {
  if(productionUI)return productionUI.renderHistory();
  const items=(data?.history||[]).filter(op=>!op.swap||op.direction==="out").map(op=>{
    const out=op.direction==="out";
    const title=op.swap?tr("Обмен"):op.reversal?labelFor("Отмена операции","Reversal"):
      op.to&&op.from?labelFor("Перевод","Transfer"):out?tr("Списание"):tr("Начисление");
    const caption=op.reversed?el("small",tr("Отменена")):op.received?
      el("small",balancesHidden?"•••":"+"+formatAmount(op.received)+" "+op.target,"swap-done"):null;
    return historyEntry({date:new Date(op.created_at),title,caption,
      icon:op.swap?"swap":op.reversal?"history":out?"out":"in",
      tone:op.reversed?"muted":op.swap?"swap":out?"out":"in",
      amount:(balancesHidden?"•••":(out?"−":"+")+formatAmount(op.amount))+" "+op.currency,
      meta:{kind:op.swap?"swap":op.reversal?"reverse":op.direction,status:op.reversed?"cancelled":"done",
        currency:op.currency,amount:op.amount,received:op.received,target:op.target,
        direction:op.reversed||op.reversal?null:op.direction},
      open:()=>transactionDetail(op)});
  });
  for(const r of data?.reviews||[]){
    const date=reviewTime(r.created);
    const title={external:labelFor("Внешний перевод","External transfer"),card:labelFor("На карту","To card"),
      sbp:labelFor("Вывод по СБП","SBP withdrawal"),stars:"Telegram Stars"}[r.kind]||tr("Вывод");
    items.push(historyEntry({date,title,icon:r.kind==="stars"?"star":r.kind==="card"?"card":"withdraw",
      tone:"request",caption:reviewStage(r.state),open:()=>reviewDetail(r,date,title),
      meta:{kind:"review",status:["new","processing","reviewed","rejected"][r.state],currency:r.kind==="stars"?"Stars":r.currency,amount:r.amount},
      amount:(balancesHidden?"•••":formatAmount(r.amount))+" "+(r.kind==="stars"?"Stars":r.currency)}));
  }
  for(const attempt of data?.attempts||[]){
    items.push(historyEntry({date:new Date(attempt.created),title:labelFor("Внешний перевод","External transfer"),
      amount:(balancesHidden?"•••":formatAmount(attempt.amount))+" "+attempt.currency,
      caption:el("small",labelFor("Не отправлен","Not sent")),tone:"muted",icon:"out",
      meta:{kind:"out",status:"failed",amount:attempt.amount,currency:attempt.currency},
      open:()=>{
        const box=el("div",undefined,"receipt review-receipt");
        box.append(el("strong",(balancesHidden?"•••":formatAmount(attempt.amount))+" "+attempt.currency));
        receiptLine(box,tr("Получатель"),attempt.masked);
        receiptLine(box,labelFor("Дата и время","Date and time"),new Date(attempt.created).toLocaleString(locale));
        finishReceipt(box,labelFor("Не отправлен","Not sent"),attempt.id);
        showSheet(labelFor("Не отправлен","Not sent"),[box]);
      }}));
  }
  renderTimeline($("#history"),items,converting.get(active?.address));
}

function recovery(target, message, retry) {
  announce(target, message, true);
  target.append(action(tr("Обновить"), retry, "reconnect"));
}

async function loadOverview(background = false) {
  const keepVisible = background === true && data;
  const version = ++overviewVersion;
  if (!keepVisible) {
    data = undefined;
    $("#dashboard").classList.add("loading-wallet");
    drawBalances();
    drawHistory();
    for (const selector of ["#overview-status", "#history-status"]) announce($(selector), tr("Загружаем данные…"));
  }
  try {
    const next = await request("/api/wallets/" + encodeURIComponent(active.address) + "/overview");
    if (version !== overviewVersion) return;
    data = next;
    $("#dashboard").classList.remove("loading-wallet");
    drawBalances();
    drawHistory();
    for (const selector of ["#overview-status", "#history-status"]) announce($(selector), "");
    return true;
  } catch (error) {
    if (version !== overviewVersion) return;
    $("#dashboard").classList.remove("loading-wallet");
    const message = keepVisible ? tr("Не удалось обновить остатки. Показаны предыдущие данные.") : error.message;
    for (const selector of ["#overview-status", "#history-status"]) recovery($(selector), message, loadOverview);
  }
}

function openWallet(wallet) {
  if(active?.address!==wallet.address)historyOptions={};
  active = wallet;
  welcome.hidden = true;
  remember("walletIndex",String(wallets.findIndex(w => w.address === wallet.address)));
  registration.hidden = true;
  $("#dashboard").hidden = false;
  $("#navigation").hidden = false;
  $("#settings").hidden = false;
  $("#wallet-name").textContent = [wallet.emoji,wallet.label || "@"+wallet.username].filter(Boolean).join(" ");
  $("#wallet-name").title = "@"+wallet.username;
  $("#wallet-address").textContent = wallet.label ? "@"+wallet.username : shortAddress(wallet.address);
  showScreen("wallet");
  return loadOverview();
}

function showSheet(title, content) {
  $(".wallet-toast")?.remove();
  const heading=$("#sheet-title");
  heading.textContent=title;
  if (title===tr("Админ-панель") && !$("#admin").hidden) {
    const version=el("small","v"+UI_VERSION,"ui-version");
    version.title=labelFor("Версия интерфейса","Interface version");
    heading.append(version);
    const mail=action(labelFor("Рассылки","Broadcasts"),()=>mailWindow(true),"secondary mail-entry");
    mail.prepend(glyph("out"));
    content=content.slice();
    content.splice(content[0]?.classList.contains("admin-tabs")?1:0,0,mail);
  }
  sheetContent.replaceChildren(...content);
  sheetContent.scrollTop = 0;
  if (sheet.open && !reducedMotion.matches) {
    sheetContent.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }],
      { duration: 200, easing: "ease-out" });
  }
  if (!sheet.open) sheet.showModal();
}

function accountSheet(title) {
  if(productionUI)return showSheet(title,[el("strong",active.label),
    action(tr("Обновить"),()=>{sheet.close();productionUI.refresh();}),
    action(tr("Настройки"),()=>{sheet.close();showScreen("services");})]);
  const list = el("div", undefined, "sheet-list");
  for (const wallet of wallets) {
    const choice = action([wallet.emoji,wallet.label || "@"+wallet.username].filter(Boolean).join(" "), () => {
      sheet.close();
      openWallet(wallet);
    }, "secondary wallet-choice");
    choice.append(el("small", (wallet.label ? "@"+wallet.username+" · " : "")+shortAddress(wallet.address)));
    if (wallet.address === active.address) choice.setAttribute("aria-current", "true");
    list.append(choice);
  }
  if (wallets.length < 3) list.append(action(tr("Добавить кошелёк"), () => {
    sheet.close();
    openCreation();
  }, "primary"));
  if (title === tr("Настройки")) {
    if (!$("#admin").hidden) list.append(action(tr("Админ-панель"), () => adminPanel()));
    list.append(action(balancesHidden ? tr("Показать суммы") : tr("Скрыть суммы"), () => {
      toggleBalances();
      accountSheet(title);
    }));
  }
  showSheet(title, [list]);
}

function animateBalance() {
  if (reducedMotion.matches) return;
  for (const node of document.querySelectorAll("#total,.asset-amount")) {
    node.animate([{filter:"blur(6px)",opacity:.15,transform:"translateY(3px)"},
      {filter:"blur(0)",opacity:1,transform:"none"}],{duration:270,easing:"ease-out"});
  }
}
function toggleBalances() {
  balancesHidden = !balancesHidden;
  $("#hide-switch").setAttribute("aria-checked",String(balancesHidden));
  remember("hidden",String(balancesHidden));
  balanceButton.setAttribute("aria-pressed", String(balancesHidden));
  const label = balancesHidden ? tr("Показать баланс") : tr("Скрыть баланс");
  balanceButton.setAttribute("aria-label", label);
  balanceButton.title = label;
  drawBalances();
  animateBalance();
  drawHistory();
}

function receive() {
  if(productionUI)return showSheet(tr("Получить"),[el("p",labelFor("Адрес для пополнения недоступен.","Deposit address unavailable."),"muted"),action(tr("Поддержка"),()=>support())]);
  const name = el("p", "@" + active.username, "muted");
  const address = el("code", active.address);
  const messages = el("p", tr("Не отправляй на этот адрес средства из других сетей."), "muted small");
  const buttons = el("div", undefined, "sheet-actions");
  buttons.append(action(tr("Скопировать адрес"), async () => {
    try {
      await navigator.clipboard.writeText(address.textContent);
      toast(tr("Адрес скопирован."));
    } catch {
      const selection = window.getSelection();
      if (selection) {
        const range = document.createRange();
        range.selectNodeContents(address);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      messages.textContent = tr("Скопируй выделенный адрес.");
    }
  }, "primary"));
  const placeholder = el("p",tr("Загружаем QR…"),"muted");
  const target = active.address;
  const user = active.username;
  const share = action(isEnglish ? "Share" : "Поделиться", async () => {
    share.disabled = true;
    try {
      if (telegram?.shareMessage && telegram.isVersionAtLeast?.("8.0")) {
        const prepared = await request("/api/share",{address:target});
        if (share.isConnected && sheet.open) telegram.shareMessage(prepared.id);
      } else {
        const text = encodeURIComponent("@"+user+"\n"+target);
        const link = "https://t.me/share/url?url=https%3A%2F%2Ft.me%2FRunoApp&text="+text;
        if (telegram?.openTelegramLink) telegram.openTelegramLink(link);
        else window.open(link,"_blank","noopener");
      }
    } catch {
      messages.textContent = isEnglish ? "Unable to share. Try again." : "Не удалось поделиться. Попробуй ещё раз.";
    } finally { share.disabled = false; }
  });
  buttons.classList.add("receive-actions");
  buttons.append(share);
  const deposit=action(labelFor("Пополнение через @RunoSup","Top up via @RunoSup"),
    ()=>support("Хочу пополнить кошелёк RunoWallet @"+user+"\n"+target));
  showSheet(tr("Получить"), [name, placeholder, address, messages, buttons, deposit]);
  qrLibrary("qrcode").then(()=>{
    if (placeholder.isConnected) placeholder.replaceWith(walletQR(target));
  }).catch(error=>recovery(placeholder,error.message,receive));
}


function reviewSaved(r){
  const title=r.kind==="external"?labelFor("Внешний перевод","External transfer"):tr("Вывод");
  const history=action(labelFor("Открыть историю","Open history"),()=>{
    sheet.close();
    showScreen("history");
  },"primary");
  const summary=el("div",undefined,"request-summary");
  summary.append(el("small",title),el("strong",r.amount+(r.kind==="stars"?" Stars":" "+r.currency)),el("span",r.destination));
  const content=[el("p",labelFor("Заявка принята","Request received")),summary,history];
  if(supportUrl)content.push(action(labelFor("Поддержка","Support"),()=>support(),"request-support"));
  showSheet(labelFor("Заявка №","Request #")+r.id,content);
  haptic("success");
}

function externalRequest(fields){
  const body={source:fields.source,kind:"external",currency:fields.currency,amount:fields.amount,
    destination:fields.recipient,key:crypto.randomUUID()};
  const status=el("p","","notice");
  const save=action(labelFor("Подтвердить","Confirm"),async()=>{
    if(save.disabled)return;
    save.disabled=true;
    try{
      const {id}=await request("/api/reviews",body);
      loadOverview(true);
      if(save.isConnected && sheet.open)reviewSaved({...body,id});
    }catch(error){announce(status,error.message,true);save.disabled=false;}
  },"primary");
  showSheet(labelFor("Внешний перевод","External transfer"),[
    el("strong",body.amount+" "+body.currency),el("code",body.destination,"review-draft"),
    el("p",labelFor("Проверь адрес перед подтверждением.","Check the address before confirming."),"muted"),
    status,save,action(tr("Изменить"),()=>transferForm(fields.recipient,fields))
  ]);
}

function openTransferCurrencies(selected, choose) {
  const options=Object.entries(tokens).map(([code,name])=>({code,label:code,name,icon:()=>assetLogo(code)}));
  openChoicePanel(labelFor("Выберите валюту","Choose currency"),options,selected,choose,true);
}

function openChoicePanel(title,options,selected,choose,searchable=false) {
  const panel = el("dialog",undefined,"sheet currency-panel");
  const heading = el("div",undefined,"sheet-head");
  if(searchable)panel.style.setProperty("--choices",options.length);
  else panel.classList.add("short-choices");
  panel.setAttribute("aria-label",title);
  const close = action("",()=>panel.close(),"icon-button");
  close.setAttribute("aria-label",tr("Закрыть"));
  close.append(el("span",undefined,"icon i-x"));
  heading.append(el("h2",title),close);
  const searchBox = el("div",undefined,"currency-search");
  const filter = Object.assign(el("input"),{
    type:"search", autocomplete:"off", spellcheck:false,
    placeholder:labelFor("Название или тикер","Name or ticker")
  });
  filter.setAttribute("aria-label",filter.placeholder);
  searchBox.append(glyph("search"),filter);
  const list = el("div",undefined,"currency-options");
  const empty = el("p",labelFor("Валюта не найдена","No currency found"),"muted");
  empty.setAttribute("role","status");
  empty.hidden = true;
  const rows = options.map(({code,label,name,icon})=>{
    const row = action("",()=>{
      choose(code);
      panel.close();
    },"currency-option");
    row.dataset.code = code;
    row.append(icon(),el("strong",label));
    if(name)row.append(el("span",name));
    if (code===selected) row.setAttribute("aria-current","true");
    list.append(row);
    return row;
  });
  filter.oninput = ()=>{
    const query = filter.value.trim().toLowerCase();
    const exact = options.some(item=>item.code===query.toUpperCase());
    for (const row of rows) {
      const code = row.dataset.code;
      row.hidden = exact ? code !== query.toUpperCase() :
        !row.textContent.toLowerCase().includes(query);
    }
    empty.hidden = rows.some(row=>!row.hidden);
    list.scrollTop = 0;
  };
  panel.onkeydown = event=>{
    const visible = rows.filter(row=>!row.hidden);
    const index = visible.indexOf(event.target);
    if (event.key==="Enter" && event.target===filter) {
      event.preventDefault();
      if (visible.length===1) visible[0].click();
    }
    if (!["ArrowDown","ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    if (event.key==="ArrowUp" && index===0) (searchable?filter:close).focus();
    else if (index<0 && event.key==="ArrowUp") visible.at(-1)?.focus();
    else visible[index+(event.key==="ArrowDown"?1:-1)]?.focus();
  };
  panel.append(heading);
  if(searchable)panel.append(searchBox);
  panel.append(list,empty);
  closeOnBackdrop(panel,()=>panel.close());
  panel.onclose = ()=>panel.remove();
  document.body.append(panel);
  panel.showModal();
  list.querySelector('[aria-current]')?.scrollIntoView({block:"nearest"});
}

function transferForm(recipient = "", draft) {
  const form = $("#transfer-template").content.firstElementChild.cloneNode(true);
  form.querySelector(".recipient-label").textContent = labelFor("Имя в RunoWallet или адрес","RunoWallet name or address");
  form.elements.recipient.maxLength=128;
  const button = form.querySelector('[type="submit"]');
  form.elements.recipient.value = recipient;
  form.elements.amount.pattern="[0-9]+([.,][0-9]{1,2})?";
  const picker = form.querySelector(".transfer-currency");
  function choose(code) {
    if (form.elements.currency.value && form.elements.currency.value!==code) haptic("selection");
    form.elements.currency.value = code;
    picker.replaceChildren(assetLogo(code),el("strong",code),el("span",tokens[code]),el("i",undefined,"icon i-chevron-down"));
    picker.setAttribute("aria-label",tr("Валюта")+", "+code+", "+tokens[code]);
    form.syncFunds?.();
  }
  choose(draft?.currency || Object.keys(tokens)[0]);
  picker.onclick = () => openTransferCurrencies(form.elements.currency.value,choose);
  if (draft) form.elements.amount.value = draft.amount;
  setupSendTools(form);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if(productionUI || !form.syncFunds())return;
    const status = form.querySelector(".notice");
    if (button.disabled) return;
    button.disabled = true;
    announce(status, "");
    const fields = {
      source: active.address,
      recipient: form.elements.recipient.value.trim(),
      currency: form.elements.currency.value,
      amount: form.elements.amount.value.trim().replace(",", "."),
    };
    form.setAttribute("aria-busy","true");
    const loading=el("div",undefined,"transfer-loading");
    const spinner=el("div",undefined,"transfer-orbit");
    spinner.append($(".brand svg").cloneNode(true));
    loading.append(spinner,el("strong",labelFor("Проверяем данные перевода","Checking transfer details")));
    loading.setAttribute("role","status");
    form.after(loading);
    form.hidden=true;
    const current=()=>sheet.open && !sheet.classList.contains("leaving") && form.isConnected && active?.address===fields.source;
    try {
      // Run the real preview and the minimum transition in parallel, including errors.
      const [result]=await Promise.allSettled([
        request("/api/transfers/preview",fields),
        new Promise(resolve=>setTimeout(resolve,350))
      ]);
      if (!current()) return;
      if (result.status==="rejected") throw result.reason;
      showConfirmation(fields,result.value);
    } catch (error) {
      if(!current())return;
      if(error.code==="external_recipient"){
        externalRequest(fields);
        return;
      }
      announce(status, error.message, true);
    } finally {
      loading.remove();
      form.hidden=false;
      form.removeAttribute("aria-busy");
      button.disabled = false;
      form.syncFunds();
    }
  });
  if(productionUI){
    button.disabled=true;
    form.append(el("small",labelFor("Переводы недоступны.","Transfers unavailable.")));
  }
  showSheet(tr("Отправить"), [form]);
}

function showConfirmation(draft, preview) {
  const requestId = crypto.randomUUID();
  const status = el("p", "", "notice");
  status.setAttribute("role", "status");
  const actions = el("div", undefined, "sheet-actions");
  const edit = action(tr("Изменить"), () => transferForm(draft.recipient, draft));
  const confirm = action(tr("Подтвердить перевод"), async () => {
    if (confirm.disabled) return;
    $("#close-sheet").disabled = true;
    edit.disabled = true;
    confirm.disabled = true;
    announce(status, "");
    try {
      await request("/api/transfers", {
        ...draft, recipient: preview.address, request_id: requestId,
      });
      if (sheet.open && actions.isConnected) sheet.close();
      toast(tr("Перевод выполнен."));
      loadOverview(true);
    } catch (error) {
      announce(status, error.message, true);
    } finally {
      $("#close-sheet").disabled = false;
      edit.disabled = false;
      confirm.disabled = false;
    }
  }, "primary");
  actions.append(confirm, edit);
  const recap=el("div",undefined,"transfer-recap");
  recap.append(assetLogo(preview.currency),
    el("strong",formatAmount(preview.amount)+" "+preview.currency),
    el("span",tr("Получатель @")+preview.username),
    el("small",tr("Комиссия 0"),"muted"));
  showSheet(tr("Подтверждение перевода"), [recap,status,actions]);
}

function scan() {
  function fallback() {
    showSheet(tr("Скан QR"), [
      el("p", tr("Выбери изображение с QR-кодом RunoWallet или введи адрес вручную."), "muted"),
      qrUpload(), action(tr("Ввести адрес"), () => transferForm()),
    ]);
  }
  if (!telegram?.initData || !telegram.isVersionAtLeast?.("6.4") || !telegram.showScanQrPopup) {
    fallback();
    return;
  }
  try {
    telegram.showScanQrPopup({ text: tr("Наведи камеру на QR-код RunoWallet.") }, (value) => {
      const address = value.trim();
      if (!/^(?:PiC[1-9A-HJ-NP-Za-km-z]{41}|PCW_[0-9A-F]{32})$/.test(address)) {
        telegram.closeScanQrPopup?.();
        showSheet(tr("Скан QR"), [
          el("p", tr("В QR-коде нет адреса RunoWallet."), "muted"),
          qrUpload(), action(tr("Повторить"), scan),
        ]);
        return true;
      }
      telegram.closeScanQrPopup?.();
      transferForm(address);
      return true;
    });
  } catch {
    fallback();
  }
}

function support(draft) {
  const url=typeof draft==="string" && draft ? supportUrl+"?text="+encodeURIComponent(draft) : supportUrl;
  if (!supportUrl) {
    showSheet(tr("Поддержка"), [el("p", tr("Аккаунт поддержки пока не подключён."), "muted")]);
  } else if (telegram?.initData && telegram.openTelegramLink) {
    telegram.openTelegramLink(url);
  } else {
    const link = el("a", tr("Открыть чат в Telegram"));
    link.href = url;
    link.rel = "noopener noreferrer";
    link.target = "_blank";
    showSheet(tr("Поддержка"), [link]);
  }
}

function parseSixDecimals(text) {
  const match = /^(\d{1,15})(?:[.,](\d{0,2}))?$/.exec(text.trim());
  if (!match) return null;
  return BigInt(match[1] + (match[2] || "").padEnd(6, "0"));
}

function usdtLabel(units) {
  const digits = units.toString().padStart(7, "0");
  const fraction = digits.slice(-6).replace(/0+$/, "");
  return formatAmount(digits.slice(0, -6) + "." + fraction) + " USDT";
}

function fees() {
  const calculator = $("#fees-template").content.firstElementChild.cloneNode(true);
  const principal = calculator.querySelector("[name=principal]");
  const rate = calculator.querySelector("[name=rate]");
  const error = calculator.querySelector(".fee-error");
  const values = calculator.querySelector(".fee-values");

  function calculate() {
    const amount = parseSixDecimals(principal.value);
    const percent = parseSixDecimals(rate.value);
    const badRate = percent === null || percent > 100000000n;
    principal.setAttribute("aria-invalid", String(amount === null));
    rate.setAttribute("aria-invalid", String(badRate));
    values.hidden = amount === null || badRate;
    if (values.hidden) {
      error.textContent = amount === null
        ? labelFor("Введи сумму от 0, до 2 знаков после запятой.","Enter a nonnegative amount with up to 2 decimals.")
        : labelFor("Введи ставку от 0 до 100%, до 2 знаков после запятой.","Enter a rate from 0 to 100% with up to 2 decimals.");
      return;
    }
    error.textContent = "";
    // Round half up once to the nearest millionth of USDT.
    const fee = (amount * percent + 50000000n) / 100000000n;
    calculator.querySelector(".fee-value").textContent = usdtLabel(fee);
    calculator.querySelector(".fee-net").textContent = usdtLabel(amount - fee);
  }

  calculator.addEventListener("input", calculate);
  calculate();
  showSheet(tr("Комиссии"), [calculator]);
}

const actions = {
  send: () => transferForm(),
  receive,
  scan: () => {
    if (!telegram?.initData || !telegram.isVersionAtLeast?.("6.4") || !telegram.showScanQrPopup) {
      scan();
      return;
    }
    showSheet(tr("Скан QR"), [
      action(tr("Открыть камеру"), () => { sheet.close(); scan(); }),
      qrUpload(),
      action(tr("Ввести адрес"), () => transferForm()),
    ]);
  },
  support,
  swap: swapSheet,
  fees,
};

for (const button of document.querySelectorAll("[data-action]")) {
  button.addEventListener("click", actions[button.dataset.action]);
}
for (const button of navButtons) button.addEventListener("click", () => showScreen(button.dataset.screen));
$("#settings").addEventListener("click", () => {
  if (registration.hidden) showScreen("services");
  else if (active) openWallet(active);
});
$("#wallet-picker").addEventListener("click", () => accountSheet(tr("Мои кошельки")));
function dismissSheet() {
  if ($("#close-sheet").disabled || !sheet.open) return;
  if (sheet.classList.contains("leaving")) return;
  if (reducedMotion.matches) return sheet.close();
  sheet.classList.add("leaving");
  const exit = sheet.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(22px)" }],
    { duration: 150, easing: "ease-in" });
  exit.onfinish = () => {
    sheet.classList.remove("leaving");
    if (sheet.open) sheet.close();
  };
}
$("#close-sheet").addEventListener("click", dismissSheet);
// A drag starting in a field or chart must not dismiss the dialog.
function closeOnBackdrop(dialog, close) {
  let startedOutside = false;
  function outside(event) {
    if (event.target !== dialog) return false;
    const rect = dialog.getBoundingClientRect();
    return event.clientX < rect.left || event.clientX > rect.right ||
      event.clientY < rect.top || event.clientY > rect.bottom;
  }
  dialog.addEventListener("pointerdown", event => {
    startedOutside = event.isPrimary && event.button === 0 && outside(event);
  });
  dialog.addEventListener("pointercancel", () => { startedOutside = false; });
  dialog.addEventListener("click", event => {
    if (startedOutside && outside(event) && dialog.open) close();
    startedOutside = false;
  });
}
closeOnBackdrop(sheet, dismissSheet);
closeOnBackdrop(createDialog, () => {
  if (!registrationButton.disabled) createDialog.close();
});
sheet.addEventListener("cancel", (event) => {
  event.preventDefault();
  dismissSheet();
});
balanceButton.addEventListener("click", toggleBalances);
$("#search-toggle").addEventListener("click", (event) => {
  search.hidden = !search.hidden;
  event.currentTarget.setAttribute("aria-expanded", String(!search.hidden));
  if (search.hidden) {
    search.value = "";
    drawBalances();
  } else search.focus();
});
search.addEventListener("input", drawBalances);
$("#sort").addEventListener("click", (event) => {
  sortByBalance = !sortByBalance;
  event.currentTarget.setAttribute("aria-pressed", String(sortByBalance));
  drawBalances();
});

const personalName = $("#wallet-label");
const customEmoji = $("#custom-emoji");
const createError = $("#create-error");
const emojiButtons = "💎 💰 🚀 🔥 ⭐ ⚡ 🪙 💳 🛍️ 🎯 🎮 🎁 🏠 🚗 ✈️ 🌴 🌙 ❤️".split(" ").map(symbol=>{
  const button = action(symbol,()=>selectEmoji(symbol),"emoji-option");
  $("#emoji-grid").append(button);
  return button;
});
function selectEmoji(value) {
  customEmoji.value = value;
  for (const button of emojiButtons) button.setAttribute("aria-pressed",String(button.textContent === value));
  $("#no-emoji").setAttribute("aria-pressed",String(!value));
  announce(createError,"");
}
customEmoji.onfocus = ()=>customEmoji.select();
customEmoji.oninput = event=>{
  if (event.isComposing) return;
  const value = customEmoji.value.trim();
  const symbols = typeof Intl.Segmenter === "function" ?
    Array.from(new Intl.Segmenter(undefined,{granularity:"grapheme"}).segment(value),x=>x.segment) : [value];
  selectEmoji(symbols.at(-1) || "");
};
$("#no-emoji").onclick = ()=>selectEmoji("");
personalName.oninput = ()=>{
  personalName.value = [...personalName.value].slice(0,32).join("");
  $("#label-count").textContent = [...personalName.value].length+" / 32";
};
function updateHandle(){
  const input=$("#username");
  input.value=input.value.replace(/^@/,"");
  $("#handle-count").textContent=input.value.length+" / 12";
  input.parentElement.classList.toggle("valid",input.validity.valid);
  announce(createError,"");
}
$("#username").oninput=updateHandle;
$("#username").onpaste=event=>{
  const text=event.clipboardData?.getData("text").trim();
  if(text?.startsWith("@")){
    event.preventDefault();
    $("#username").value=text.slice(1,13);
    updateHandle();
  }
};
function openCreation() {
  registration.reset();
  updateHandle();
  personalName.placeholder = tr("Кошелёк")+" "+(wallets.length+1);
  personalName.oninput();
  selectEmoji("");
  registration.hidden = false;
  createDialog.showModal();
  registration.scrollTop = 0;
}
$("#close-create").onclick = ()=>createDialog.close();
createDialog.oncancel = event=>{ if (registrationButton.disabled) event.preventDefault(); };
createDialog.onclose = ()=>{ registration.hidden = true; };
$("#welcome-create").onclick = openCreation;
function showWelcome() {
  welcome.hidden = false;
  $("#welcome-language span").textContent = isEnglish ? "Русский" : "English";
}
$("#welcome-language").onclick = ()=>{
  isEnglish = !isEnglish;
  locale = isEnglish ? "en-US" : "ru-RU";
  languageMenu.value = isEnglish ? "en" : "ru";
  remember("language",languageMenu.value);
  translateMarkup();
  $("#preferences").replaceChildren();
  setupPreferences();
  showWelcome();
};

registration.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (registrationButton.disabled) return;
  registrationButton.disabled = $("#close-create").disabled = true;
  registration.setAttribute("aria-busy", "true");
  announce(createError, "");
  try {
    const wallet = await request("/api/wallets", { username: $("#username").value,
      label:personalName.value.trim() || personalName.placeholder, emoji:customEmoji.value.trim() });
    wallets.push(wallet);
    createDialog.close();
    registration.reset();
    openWallet(wallet);
  } catch (error) {
    announce(createError, error.message, true);
    createError.scrollIntoView({block:"nearest"});
  } finally {
    registrationButton.disabled = $("#close-create").disabled = false;
    registration.removeAttribute("aria-busy");
  }
});

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const cardDialog = $("#card-dialog");
const stage = $("#card-stage");

function updateCard() {
  if (!cardDialog.open) return;
  $("#card-name").textContent = productionUI ? active.label : "@" + active.username;
  $("#card-address").textContent = productionUI ? "" : shortAddress(active.address);
  $("#card-total").textContent = $("#total").getAttribute("aria-label") || $("#total").textContent;
  $("#card-total").classList.toggle("compact", $("#total").classList.contains("compact"));
  $("#card-total").classList.toggle("long", $("#total").classList.contains("long"));
  $("#card-note").textContent = [tr("Баланс"),$("#price-status").textContent].filter(Boolean).join(" · ");
}

$("#open-card").onclick = () => {
  $("#card-status").textContent = "";
  cardDialog.showModal();
  updateCard();
  if (reducedMotion.matches) return;
  const start = $(".balance-card").getBoundingClientRect();
  const end = stage.getBoundingClientRect();
  const dy = start.top + start.height / 2 - end.top - end.height / 2;
  stage.animate([{transform: `translateY(${dy}px) scale(.96)`}, {transform: "none"}],
    {duration: 380, easing: "cubic-bezier(.2,.8,.25,1)"});
};
$("#close-card").onclick = () => cardDialog.close();
closeOnBackdrop(cardDialog, () => cardDialog.close());
$("#card-qr").onclick = () => {
  cardDialog.close();
  receive();
};
$("#card-copy").onclick = async () => {
  const address = active.address;
  try {
    await navigator.clipboard.writeText(address);
    toast(tr("Адрес скопирован"));
  } catch {
    $("#card-status").textContent = address;
  }
};

function tiltCard(event) {
  if (!event.isPrimary || reducedMotion.matches) return;
  // Measure the stationary hit area, never the rotating face.
  const rect = stage.getBoundingClientRect();
  const axis = value => Math.max(-1, Math.min(1, value * 2 - 1));
  const x = axis((event.clientX - rect.left) / rect.width);
  const y = axis((event.clientY - rect.top) / rect.height);
  stage.classList.add("tracking");
  stage.style.setProperty("--rx", -y * 10 + "deg");
  stage.style.setProperty("--ry", x * 13 + "deg");
  stage.style.setProperty("--light-x", 50 + x * 48 + "%");
  stage.style.setProperty("--light-y", 50 + y * 48 + "%");
  stage.style.setProperty("--shift", x * 8 + "px");
}
function levelCard() {
  stage.classList.remove("tracking");
  for (const prop of ["--rx","--ry","--light-x","--light-y","--shift"]) stage.style.removeProperty(prop);
}
stage.onpointerdown = event => {
  if (!event.isPrimary || reducedMotion.matches) return;
  stage.setPointerCapture(event.pointerId);
  tiltCard(event);
};
stage.onpointermove = tiltCard;
stage.onpointerleave = event => {
  if (!stage.hasPointerCapture(event.pointerId)) levelCard();
};
stage.onpointerup = stage.onpointercancel = stage.onlostpointercapture = levelCard;
cardDialog.addEventListener("close", levelCard);
reducedMotion.addEventListener("change", levelCard);

// Presentation only. Server routes check the authenticated Telegram account.
function setAdminView(enabled) {
  $("#admin").hidden = !enabled;
  $("#admin").onclick = enabled ? () => adminPanel() : null;
  updateCard();
}

async function start() {
  setAdminView(false);
  announce(notice, tr(walletSession ? "Загружаем кошельки…" : "Загружаем…"));
  try {
    const mode = await request("/api/mode");
    if(mode.production){
      productionUI=productionDashboard(mode);
      productionUI.refresh();
      updatePrices();
      drawBalances();
      if(preference("hidden","false")==="true" && !balancesHidden)toggleBalances();
      return;
    }
    if (!mode.demo && !walletSession) await resumeSession();
    if (!mode.demo && !walletSession) {
      const pinState = await request("/api/pin");
      announce(notice,"");
      enterPin(pinState.configured ? "unlock" : "setup");
      return;
    }
    $("#change-pin").hidden = mode.demo;
    $("#lock-setting").hidden = mode.demo;
    armWalletLock();
    updatePrices();
    supportUrl = mode.support_url || "";
    wallets = await request("/api/wallets");
    if (!mode.demo && !walletSession) return;
    const access = request("/api/access").then(({ admin }) => {
      setAdminView(mode.demo === false && admin === true);
    }).catch(() => setAdminView(false));
    if (preference("hidden","false") === "true" && !balancesHidden) toggleBalances();
    if (wallets.length) await openWallet(wallets[Number(preference("walletIndex","0"))] || wallets[0]);
    else showWelcome();
    await access;
    announce(notice, "");
  } catch (error) {
    recovery(notice, error.message, start);
  }
}

function refreshWallet() {
  if (document.hidden || !active || !registration.hidden || $("#wallet-refresh").disabled) return;
  updatePrices();
  if(productionUI)productionUI.refresh();
  else if (data) loadOverview(true);
}
setInterval(refreshWallet, 30000);
document.addEventListener("visibilitychange", refreshWallet);
setupPreferences();
setupExperience();
start();


function marketSheet(code, amount, icon) {
  if(fiatCodes.has(code))return fiatSheet(code);
  const panel = el("section", undefined, "quotes");
  const head = el("div"), pair = el("div"), price = el("strong","—"), change = el("b");
  pair.append(el("small",code+" / USD"), price);
  head.append(icon,pair,change);
  const card = el("section"), date = action("",()=>select(-1),"quote-date");
  const plot = el("canvas"), ticks = el("div"), tabs = el("div"), balance = el("footer");
  const status = el("small"), retry = action(tr("Повторить"),()=>load(days));
  plot.tabIndex = 0;
  plot.setAttribute("role","slider");
  plot.setAttribute("aria-label",tr("Цена по времени"));
  plot.setAttribute("aria-valuemin","0");
  date.title = tr("К последней цене");
  card.append(date,plot,ticks);
  panel.append(head,card,tabs,status,retry,balance);
  showSheet(tokens[code]+" 💎",[panel]);
  let days, points=[], index=-1, timer, version=0;
  const labels = {1:tr("24 ч"),7:tr("7 дней"),30:tr("30 дней")};
  for (const d of Object.keys(labels)) tabs.append(action(labels[d],()=>load(d),"period"));
  const time = (t,full=false)=>new Date(t*1000).toLocaleString(locale,{
    ...(full||days!=="1"?{day:"numeric",month:"short"}:{}),
    ...(full||days==="1"?{hour:"2-digit",minute:"2-digit"}:{})
  });
  function select(i) {
    if (!points.length) return;
    index=i;
    const n=points.length-1, j=i<0?n:i;
    const [stamp,value]=points[j];
    price.textContent="$"+rateNumber(Number(value));
    date.textContent="Kraken · "+time(stamp,true)+(i<0?"":"  ↺");
    plot.setAttribute("aria-valuenow",j);
    plot.setAttribute("aria-valuetext",date.textContent+" "+price.textContent);
    const c=plot.getContext("2d"), w=plot.clientWidth,h=plot.clientHeight;
    const ratio=window.devicePixelRatio||1;
    plot.width=w*ratio; plot.height=h*ratio; c.scale(ratio,ratio);
    const values=points.map(p=>Number(p[1])), lo=Math.min(...values), span=Math.max(...values)-lo;
    const x=k=>7+(w-14)*k/n, y=k=>span?h-10-(h-20)*(values[k]-lo)/span:h/2;
    const light=document.documentElement.classList.contains("light");
    c.strokeStyle=light?"#bccde3":"#304156"; c.setLineDash([3,5]);
    for(const a of [10,h/2,h-10]) { c.beginPath(); c.moveTo(0,a); c.lineTo(w,a); c.stroke(); }
    c.setLineDash([]); c.beginPath();
    values.forEach((v,k)=>c.lineTo(x(k),y(k)));
    c.strokeStyle=light?"#1066b7":"#77d6ff"; c.lineWidth=1.8; c.lineJoin="round"; c.stroke();
    c.lineTo(x(n),h); c.lineTo(x(0),h);
    const fill=c.createLinearGradient(0,0,0,h);
    fill.addColorStop(0,"#40beff63"); fill.addColorStop(1,"#40beff00");
    c.fillStyle=fill; c.fill();
    c.beginPath(); c.moveTo(x(j),0); c.lineTo(x(j),h);
    c.strokeStyle="#a2dcff80"; c.lineWidth=1; c.stroke();
    c.beginPath(); c.arc(x(j),y(j),4,0,7); c.fillStyle="#62cbff"; c.fill();
    c.strokeStyle="white"; c.lineWidth=2; c.stroke();
  }
  function pointer(e) {
    const rect=plot.getBoundingClientRect();
    select(Math.round(Math.min(1,Math.max(0,(e.clientX-rect.left-7)/(rect.width-14)))*(points.length-1)));
  }
  plot.onpointerdown=e=>{plot.setPointerCapture(e.pointerId);pointer(e);};
  plot.onpointermove=pointer;
  plot.onkeydown=e=>{
    if(["ArrowLeft","ArrowRight","End","Home"].includes(e.key)) {
      e.preventDefault();
      const next=(index<0?points.length-1:index)+(e.key==="ArrowLeft"?-1:1);
      select(e.key==="End"?-1:e.key==="Home"?0:Math.max(0,Math.min(points.length-1,next)));
    }
  };
  const observer=new ResizeObserver(()=>select(index));
  observer.observe(plot);
  sheet.addEventListener("close",()=>{version++;clearTimeout(timer);observer.disconnect();},{once:true});
  async function load(d) {
    clearTimeout(timer);
    const id=++version;
    if(days!==d) {
      days=d; points=[]; index=-1; card.hidden=balance.hidden=change.hidden=true;
      price.textContent="—";
      [...tabs.children].forEach(b=>b.setAttribute("aria-pressed",b.textContent===labels[d]));
    }
    retry.hidden=true;
    status.hidden=!!points.length; status.textContent=tr("Загружаем цены Kraken…");
    try {
      const result=await request("/api/chart/"+code+"/"+d);
      if(id!==version||!panel.isConnected)return;
      const selected=points[index]?.[0];
      points=result.points;
      const n=points.length-1,last=Number(points[n][1]);
      const pct=(last/points[0][1]-1)*100;
      change.textContent=(pct>0?"+":"")+pct.toLocaleString(locale,{minimumFractionDigits:2,maximumFractionDigits:2})+"%";
      change.className=pct<0?"down":"up";
      ticks.replaceChildren(...[0,Math.floor(n/2),n].map(k=>el("span",time(points[k][0]))));
      const current = data?.balances[code] ?? amount;
      balance.replaceChildren(el("span",balancesHidden?"•••":formatAmount(current)+" "+code),
        el("strong",balancesHidden||current===undefined?"•••":"≈ "+dollars(comparableAmount(current)*comparableAmount(points[n][1]),denomination.value)));
      card.hidden=balance.hidden=change.hidden=false; status.hidden=true;
      plot.setAttribute("aria-valuemax",n);
      select(selected===undefined?-1:points.findIndex(p=>p[0]===selected));
    } catch(error) {
      if(id!==version)return;
      status.hidden=retry.hidden=false;
      status.textContent=points.length?tr("Не удалось обновить график. Данные могут устареть."):error.message;
    }
    if(id===version&&panel.isConnected&&sheet.open)timer=setTimeout(()=>load(d),30000);
  }
  load("1");
}

function overBalance(code,raw){
  if(data?.balances?.[code]===undefined || !/^\d{1,12}([.]\d{1,18})?$/.test(raw))return false;
  const units=v=>{const [w,f=""]=v.split(".");return BigInt(w+f.padEnd(18,"0"));};
  return units(raw)>units(data.balances[code]);
}
function assetPicker(label, start) {
  const row = el("label", label, "asset-choice");
  const select = el("select");
  select.append(...Object.keys(tokens).map(k=>new Option(k,k)));
  select.value = start;
  const icon = el("span");
  const refresh = ()=>icon.replaceChildren(assetLogo(select.value));
  select.addEventListener("change",refresh);
  refresh();
  const chip=el("span",undefined,"asset-chip");
  chip.append(icon,select);
  row.append(chip);
  return {row,select,refresh};
}

function displayEstimate(n) {
  if (!Number.isFinite(n)) return tr("Нет курса");
  if (n>0 && n<0.01) return "< "+(0.01).toLocaleString(locale);
  return n.toLocaleString(locale,{maximumFractionDigits:2});
}

function swapSheet() {
  const t = labelFor;
  const pay = assetPicker(t("Отдаёте","You pay"),"GRAM");
  const get = assetPicker(t("Получаете","You receive"),"USDT");
  const amount = el("input");
  amount.inputMode = "decimal";
  amount.placeholder = "0.00";
  amount.setAttribute("aria-label",tr("Сумма"));
  const info = el("small"), status = el("p","","notice");
  const box = el("div",undefined,"sheet-list");
  const reverse = action("⇅",()=>{
    [pay.select.value,get.select.value] = [get.select.value,pay.select.value];
    pay.refresh(); get.refresh(); reset();
  },"flip-pair");
  reverse.setAttribute("aria-label",t("Поменять местами","Reverse pair"));
  const output=el("output","","estimate");
  let pending, version = 0;
  function reset(){
    version++; pending=null;
    const a=pay.select.value,b=get.select.value;
    const n=Number(amount.value.replace(",","."));
    const rate=Number(quote(a)?.price)/Number(quote(b)?.price);
    output.textContent=a===b?t("Выберите другую валюту","Choose another currency"):
      (n>0?"≈ "+displayEstimate(n*rate*0.995):"0")+" "+b;
    info.textContent = t("Доступно · ","Available · ")+(balancesHidden?"•••":formatAmount(data?.balances[pay.select.value]))+" "+pay.select.value;
    status.textContent="";
    submit.disabled=a===b || !Number.isFinite(n) || n<=0;
    if(amount.value && !/^\d+([.,]\d{0,2})?$/.test(amount.value.trim())){
      announce(status,t("Максимум 2 знака после запятой","Use up to 2 decimals"),true);
      submit.disabled=true;
    }
    if(overBalance(a,amount.value.trim().replace(",","."))){
      announce(status,tr("Недостаточно средств."),true);
      submit.disabled=true;
    }
    if(productionUI || converting.has(active.address)) submit.disabled=true;
    submit.textContent=productionUI?t("Обмен недоступен","Swap unavailable"):t("Рассчитать","Get quote");
  }
  const submit = action("",async()=>{
    const current=version;
    const confirming=!!pending;
    const body=pending || {source:active.address, currency:pay.select.value,target:get.select.value,
      amount:amount.value.trim().replace(",","."),request_id:crypto.randomUUID()};
    submit.disabled=true;
    if(confirming){
      const address=body.source;
      if(converting.has(address))return;
      converting.set(address,t("Обмен в работе · ","Swap in progress · ")+body.currency+" → "+body.target);
      sheet.close();
      showScreen("history");
      drawHistory();
      try{
        await request("/api/swap",body);
        converting.delete(address);
        if(active?.address===address)await loadOverview(true);
      }catch(e){
        converting.delete(address);
        if(active?.address===address){
          drawHistory();
          announce($("#history-status"),e.message,true);
        }
      }
      return;
    }
    try {
      const result=await request("/api/swap/preview",body);
      if(current!==version || !box.isConnected || !sheet.open) return;
      output.textContent=formatAmount(result.receive)+" "+body.target;
      pending={...body,receive:result.receive};
      announce(status,tr("Комиссия")+" · "+formatAmount(result.fee)+" "+body.currency);
      submit.textContent=t("Получить ","Receive ")+formatAmount(result.receive)+" "+body.target;
    } catch(e) {
      if(current===version){
        announce(status,e.message,true);
      }
    } finally {
      if(current===version) submit.disabled=false;
    }
  },"primary");
  box.oninput=reset;
  box.refreshRates=()=>{if(!pending && (productionUI || !submit.disabled)) reset();};
  box.append(pay.row,amount,info,reverse,get.row,output,el("small",t("Комиссия 0,5%","0.5% fee")),status,submit);
  reset();
  showSheet(tr("Обмен"),[box]);
}

function sbpPhoneField(){
  const field=el("div",undefined,"sbp-phone");
  const label=el("label",labelFor("Телефон получателя","Recipient phone"));
  const input=Object.assign(el("input"),{type:"tel",name:"phone",inputMode:"tel",autocomplete:"tel",
    placeholder:"+7 (___) ___-__-__",required:true,spellcheck:false});
  const status=el("small","","review-hint");
  status.id="phone-validity";
  status.setAttribute("role","status");
  input.setAttribute("aria-describedby",status.id);
  label.append(input);
  field.append(label,status);
  function format(raw,cursor){
    let digits=raw.replace(/\D/g,"");
    let count=raw.slice(0,cursor).replace(/\D/g,"").length;
    if(/^\s*\+7/.test(raw)||(/^[78]/.test(digits)&&digits.length>=11)){
      digits=digits.slice(1);
      count--;
    }
    const invalid=/[^\d\s()+-]/.test(raw)||digits.length>10;
    digits=digits.slice(0,10);
    let value=!digits&&/^\s*(?:\+|[78]|\+7)$/.test(raw)?(raw.trim()==="+"?"+":"+7 ("):"";
    if(raw==="8"||raw==="7"){
      digits="";
      value="+7 (";
    }
    for(let i=0;i<digits.length;i++){
      value+=({0:"+7 (",3:") ",6:"-",8:"-"}[i]||"")+digits[i];
    }
    input.value=value;
    let pos=Math.min(4,value.length);
    while(pos<value.length&&count>0)if(/\d/.test(value[pos++]))count--;
    input.setSelectionRange(pos,pos);
    const ok=digits.length===10&&!invalid;
    const error=invalid||(!ok&&digits.length>0);
    input.setAttribute("aria-invalid",String(error));
    announce(status,invalid?labelFor("Проверьте ввод и введите номер заново.","Check the number and re-enter it."):
      ok?labelFor("Формат верный","Valid format"):
      digits?labelFor("Нужно 10 цифр после +7","Enter 10 digits after +7"):"",error);
    input.setCustomValidity(error?status.textContent:"");
  }
  input.oninput=()=>format(input.value,input.selectionStart);
  input.onbeforeinput=e=>{
    if(!e.cancelable||input.selectionStart!==input.selectionEnd||!/^deleteContent(Backward|Forward)$/.test(e.inputType))return;
    e.preventDefault();
    const step=e.inputType==="deleteContentBackward"?-1:1;
    if(input.value.length<=4){format("",0);field.dispatchEvent(new Event("input",{bubbles:true}));return;}
    let i=input.selectionStart+(step<0?-1:0);
    while(i>=4&&i<input.value.length&&!/\d/.test(input.value[i]))i+=step;
    if(i>=4&&i<input.value.length){
      format(input.value.slice(0,i)+input.value.slice(i+1),i);
      field.dispatchEvent(new Event("input",{bubbles:true}));
    }
  };
  return {field,number:()=>input.validity.valid && input.value.replace(/\D/g,"").length===11
    ? "+"+input.value.replace(/\D/g,"") : ""};
}

function payoutSheet(kind,title){
  const t=labelFor, stars=kind==="stars";
  const phone=kind==="sbp"?sbpPhoneField():null;
  let submitting=false;
  const box=el("div",undefined,"sheet-list");
  const asset=assetPicker(t("Средства","Source asset"),"GRAM");
  const amount=el("input"), recipient=el("input"), region=el("select");
  const field=el("label",stars?t("Бюджет","Budget"):tr("Сумма"));
  amount.inputMode="decimal";
  amount.placeholder="0.00";
  field.append(amount);
  if(kind==="sbp"){
    region.append(new Option("",""));
  }
  if(kind==="card"){
    region.append(...[t("Украина","Ukraine"),t("Беларусь","Belarus"),t("Евросоюз","European Union")].map(v=>new Option(v,v)));
    region.setAttribute("aria-label",t("Регион","Region"));
  }
  if(stars){
    recipient.placeholder="@username";
    recipient.maxLength=33;
  }
  const cost=el("output","","estimate");
  const receive=el("output","","estimate");
  const fee=el("small"), hint=el("small");
  hint.className="review-hint";
  hint.setAttribute("role","status");
  let count=0n;
  const key=crypto.randomUUID();
  const submit=action(t("Подтвердить вывод","Confirm withdrawal"),async()=>{
    if(submitting || !calculate()) return;
    submitting=submit.disabled=true;
    box.inert=true;
    try{
      const body={source:active.address,kind,currency:asset.select.value,
        amount:stars?String(count):amount.value.trim().replace(",","."),
        destination:stars?"@"+recipient.value.trim().replace(/^@/,""):kind==="card"?["UA","BY","EU"][region.selectedIndex]:region.value,key};
      if(phone)body.phone=phone.number();
      const {id}=await request("/api/reviews",body);
      loadOverview(true);
      if(box.isConnected && sheet.open)reviewSaved({...body,id});
    }catch(e){announce(hint,e.message,true);submit.disabled=false;}
    finally{submitting=box.inert=false;}
  },"primary");
  function calculate(){
    submit.disabled=true;
    hint.dataset.error="false";
    const code=asset.select.value, raw=amount.value.trim().replace(",",".");
    const rate=code==="RUB"?1:Number(quote(code)?.price)/Number(quote("RUB")?.price);
    const user=recipient.value.trim().replace(/^@/,"");
    const valid=/^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(user);
    hint.textContent=stars&&!valid?t("Введите @username","Enter @username"):"";
    const payLabel=t("Вы платите · ","You pay · ");
    const netLabel=t("Вы получаете · ","You receive · ");
    cost.textContent=payLabel+"— "+code;
    receive.textContent=netLabel+"— "+(stars?"Stars":"₽");
    fee.textContent=stars?"1 Star = 1,30 ₽":t("Комиссия 2%","Fee 2%");
    if(!raw)return false;
    if(!/^[0-9]{1,12}([.][0-9]{1,2})?$/.test(raw)||Number(raw)<=0){
      fee.textContent=t("Введите сумму больше нуля, до двух знаков после запятой","Enter a positive amount with up to two decimals");
      return false;
    }
    const n=Number(raw);
    if(!Number.isFinite(rate)||rate<=0){fee.textContent=tr("Нет курса");return false;}
    if(stars){
      const fixed=(v,digits)=>{
        const [whole,part=""]=String(v).split(".");
        return BigInt(whole+part.padEnd(digits,"0").slice(0,digits));
      };
      const budget=fixed(raw,2);
      const price=code==="RUB"?1n:fixed(quote(code).price,18);
      const rubPrice=code==="RUB"?1n:fixed(quote("RUB").price,18);
      count=budget*price/(6500n*rubPrice)*50n;
      const spent=(count*130n*rubPrice+price-1n)/price;
      const units=c=>displayEstimate(Number(c)/100)+" "+code;
      cost.textContent=t("Потребуется ≈ ","Required ≈ ")+units(spent);
      receive.textContent=netLabel+count.toLocaleString(locale)+" Stars";
      fee.textContent=t("Останется ≈ ","Unspent ≈ ")+units(budget-spent)+" · 50 Stars = 65 ₽";
      if(!count || count>9999999n){
        announce(hint,!count?t("Минимум 50 Stars","Minimum 50 Stars"):t("Уменьшите сумму","Reduce the amount"),true);
        return false;
      }
    }else{
      const rub=n*rate;
      cost.textContent=payLabel+displayEstimate(n)+" "+code;
      receive.textContent=netLabel+"≈ "+displayEstimate(rub*.98)+" ₽";
      fee.textContent=t("Комиссия 2% · ","Fee 2% · ")+displayEstimate(rub*.02)+" ₽";
    }
    submit.disabled=submitting || !!productionUI || stars&&!valid || !!phone&&(!region.value||!phone.number());
    if(overBalance(code,raw)){
      announce(hint,tr("Недостаточно средств."),true);
      submit.disabled=true;
    }
    return !submit.disabled;
  }
  box.oninput=calculate;
  box.refreshRates=calculate;
  box.append(asset.row,field,cost,receive,fee,hint);
  if(stars)box.append(recipient);
  if(kind==="sbp"){
    const banks=el("fieldset",undefined,"bank-list");
    banks.append(el("legend",t("Банк получателя","Receiving bank")));
    for(const [name,id] of [["Сбер","111"],["Т-Банк","004"],["ВТБ","005"],["Альфа-Банк","008"],["Другой",""]]){
      const row=el("label");
      const choice=Object.assign(el("input"),{type:"radio",name:"bank",value:name});
      region.append(new Option(name,name));
      choice.oninput=()=>{region.value=name;};
      const logo=id?Object.assign(el("img"),{src:"/payout/bank"+id,alt:"",width:30,height:30}):el("b","•••");
      row.append(logo,el("span",id?name:t("Другой","Other")),choice);
      banks.append(row);
    }
    box.append(phone.field);
    box.append(banks);
  }
  if(kind==="card"){
    const destination=el("label",kind==="card"?t("Регион","Region"):t("Банк получателя","Receiving bank"));
    destination.append(region);
    box.append(destination);
  }
  if(productionUI){submit.disabled=true;submit.textContent=t("Способ временно недоступен","Method unavailable");}
  box.append(submit);
  calculate();
  showSheet(title,[box]);
}

for(const [kind,title,desc] of [
  ["sbp",labelFor("СБП","SBP"),labelFor("Банки России · 2%","Russian banks · 2%")],
  ["card",labelFor("Иностранные карты","International cards"),labelFor("Украина, Беларусь, ЕС · 2%","Ukraine, Belarus, EU · 2%")],
  ["stars","Telegram Stars",labelFor("По @username · 1,30 ₽","By username · 1.30 RUB")]
]){
  const button=action("",()=>payoutSheet(kind,title),"payout "+kind);
  const label=el("span",title);
  label.append(el("small",desc));
  const badge=el("b");
  badge.append(Object.assign(el("img"),{src:"/payout/"+kind+".svg",width:32,height:32,alt:""}));
  button.append(badge,label,el("span","›"));
  $("#payouts").append(button);
}
