let walletSession = "";
let chartsEnabled = preference("charts","true") === "true";
const labelFor = (ru,en) => isEnglish ? en : ru;

function syncChoices() {
  $("#currency-chip").textContent = denomination.value;
  $("#lang-chip").textContent = languageMenu.value.toUpperCase();
  $("#asset-currency").textContent = (isEnglish ? "Balance · " : "Баланс · ")+denomination.value;
  $("#currency-setting small").textContent = denomination.value;
  $("#language-setting small").textContent = isEnglish ? "English" : "Русский";
}

function chooseOption(menu) {
  const language = menu === languageMenu;
  const names = language ? {ru:"Русский",en:"English"} : {
    USD:"$ · USD", RUB:"₽ · RUB", EUR:"€ · EUR", UAH:"₴ · UAH", GBP:"£ · GBP", CNY:"¥ · CNY"
  };
  const list = el("div", undefined, "sheet-list");
  for (const [value,name] of Object.entries(names)) {
    const button = action(name,()=>{
      sheet.close();
      if (menu.value !== value) {
        menu.value = value;
        menu.onchange();
      }
    },"secondary wallet-choice");
    if (menu.value === value) button.setAttribute("aria-current","true");
    list.append(button);
  }
  showSheet(language ? labelFor("Язык","Language") : labelFor("Стоимость активов","Asset currency"),[list]);
}

function setupPreferences() {
  $("#currency-chip").onclick = ()=>chooseOption(denomination);
  $("#lang-chip").onclick = ()=>chooseOption(languageMenu);
  function group() {
    const box = el("div", undefined, "setting-group");
    $("#preferences").append(box);
    return box;
  }
  function line(box,icon,text,handler,id,checked) {
    const button = action("",handler,"setting");
    if (id) button.id = id;
    button.append(glyph(icon),el("span",text));
    if (checked !== undefined) {
      button.setAttribute("role","switch");
      button.setAttribute("aria-checked",String(checked));
      button.append(el("i"));
    } else {
      button.append(el("small"),el("span",undefined,"icon i-chevron-right"));
    }
    box.append(button);
  }
  const view = group();
  line(view,"eye",labelFor("Скрывать баланс","Hide balance"),toggleBalances,"hide-switch",false);
  line(view,"activity",labelFor("Графики активов","Asset charts"),e=>{
    chartsEnabled = !chartsEnabled;
    remember("charts",String(chartsEnabled));
    e.currentTarget.setAttribute("aria-checked",String(chartsEnabled));
    drawBalances();
  },"chart-switch",chartsEnabled);
  line(view,"chart",labelFor("Стоимость активов","Asset currency"),()=>chooseOption(denomination),"currency-setting");
  line(view,"globe",labelFor("Язык","Language"),()=>chooseOption(languageMenu),"language-setting");
  const tools = group();
  line(tools,"swap",tr("Курсы валют"),showRates);
  line(tools,"in",labelFor("Подписки","Subscriptions"),()=>mailWindow(false),"subscriptions");
  line(tools,"headphones",tr("Поддержка"),support);
  const experience = group();
  line(experience,"grid",labelFor("Оформление","Appearance"),appearanceSheet,"appearance-setting");
  line(experience,"activity",labelFor("Виброотклик","Haptic feedback"),e=>{
    hapticsOn=!hapticsOn;
    remember("haptics",String(hapticsOn));
    e.currentTarget.setAttribute("aria-checked",String(hapticsOn));
    haptic("light");
  },"haptic-switch",hapticsOn);
  const account = group();
  line(account,"wallet",tr("Мои кошельки"),()=>accountSheet(tr("Мои кошельки")));
  line(account,"lock",labelFor("Изменить PIN-код","Change PIN"),()=>enterPin("change"),"change-pin");
  line(account,"lock",labelFor("Автоблокировка","Auto-lock"),lockSheet,"lock-setting");
  $("#lock-setting").hidden=true;
  syncChoices();
}

function transactionDetail(op) {
  const box = el("div",undefined,"receipt review-receipt");
  const incoming = op.direction === "in";
  const title = op.swap ? tr("Обмен") : op.reversal ? labelFor("Отмена операции","Reversal") :
    !op.source ? tr("Начисление") : !op.recipient ? tr("Списание") :
    incoming ? labelFor("Получено","Received") : labelFor("Отправлено","Sent");
  const value = balancesHidden ? "••••" : (incoming ? "+" : "−")+formatAmount(op.amount);
  const sum = el("strong",value+" "+op.currency);
  sum.dataset.direction = op.direction;
  box.append(sum);
  if(op.reversed)box.append(el("p",tr("Отменена")));
  if(op.received)box.append(el("strong","+"+(balancesHidden?"••••":formatAmount(op.received))+" "+op.target));
  if(op.from)receiptLine(box,tr("Отправитель"),"@"+op.from);
  if(op.to)receiptLine(box,tr("Получатель"),"@"+op.to);
  receiptLine(box,labelFor("Дата и время","Date and time"),new Date(op.created_at).toLocaleString(locale));
  finishReceipt(box,title,op.id??op.transaction_id??op.operation_id);
  showSheet(title,[box]);
}

function showUnlockIntro() {
  if (reducedMotion.matches) return;
  const intro = $("#unlock-intro").content.firstElementChild.cloneNode(true);
  document.body.append(intro);
  // Never leave an overlay behind if the WebView interrupts the animation.
  const fallback = setTimeout(()=>intro.remove(), 1500);
  intro.addEventListener("animationend", event=>{
    if (event.target !== intro) return;
    clearTimeout(fallback);
    intro.remove();
  });
}

function enterPin(mode) {
  const panel = $("#pin-panel");
  const changing = mode === "change";
  const initial = changing ? "current" : mode === "setup" ? "new" : "unlock";
  let step = initial, digits = "", current = "", first = "", busy = false;
  const titles = {
    unlock:labelFor("Введите PIN-код","Enter PIN"),current:labelFor("Текущий PIN-код","Current PIN"),
    new:labelFor("Создайте PIN-код","Create a PIN"),repeat:labelFor("Повторите PIN-код","Confirm PIN")
  };
  const title = el("h2",titles[step]);
  title.id="pin-title";
  panel.setAttribute("aria-labelledby",title.id);
  const status = el("p","","pin-status");
  status.setAttribute("role","status");
  const dots = el("div",undefined,"pin-dots");
  const keys = el("div",undefined,"pin-keys");
  const logo = el("div",undefined,"pin-lock");
  logo.append(glyph("lock"));
  const sequence=changing ? ["current","new","repeat"] : ["new","repeat"];
  const progress=el("div",undefined,"pin-steps");
  progress.setAttribute("aria-hidden","true");
  if(mode!=="unlock")for (const stage of sequence)progress.append(el("i"));
  const heading=el("div",undefined,"pin-heading");
  heading.append(title,status);
  for (let i=0;i<4;i++) dots.append(el("i"));
  panel.replaceChildren(logo,progress,heading,dots,keys,el("p",labelFor("Не сообщайте PIN-код другим лицам","Never share your PIN, even with support"),"muted small"));
  $("#dashboard").hidden = $("#navigation").hidden = $("#settings").hidden = true;
  panel.hidden = false;
  window.scrollTo(0,0);
  function render(error="") {
    const changed=title.textContent!==titles[step];
    title.textContent = titles[step];
    status.textContent = error || ({
      unlock:labelFor("Для входа в кошелёк","To access your wallet"),
      current:labelFor("Введите действующий код","Confirm your current PIN"),
      new:labelFor("Один код из 4 цифр для всех кошельков","4 digits for all your wallets"),
      repeat:labelFor("Введите код ещё раз для подтверждения","Enter the same 4 digits again")
    })[step];
    [...progress.children].forEach((bar,i)=>bar.classList.toggle("done",i<=sequence.indexOf(step)));
    if(changed && !reducedMotion.matches)heading.animate([{opacity:0,transform:"translateY(6px)"},{opacity:1,transform:"none"}],{duration:225});
    status.hidden = !status.textContent;
    status.classList.toggle("invalid",!!error);
    dots.setAttribute("role","img");
    dots.setAttribute("aria-label",labelFor("Введено цифр: ","Digits entered: ")+digits.length+"/4");
    [...dots.children].forEach((dot,i)=>dot.classList.toggle("filled",i<digits.length));
    if (error) haptic("error");
    if (error && !reducedMotion.matches) dots.animate([0,-7,7,-4,4,0].map(x=>({transform:"translateX("+x+"px)"})),{duration:270});
  }
  function leave() {
    document.removeEventListener("keydown",keyboard);
    digits = current = first = "";
    panel.hidden = true;
    panel.replaceChildren();
    if (changing) $("#dashboard").hidden = $("#navigation").hidden = $("#settings").hidden = false;
    else {
      start();
      showUnlockIntro();
    }
  }
  async function press(key) {
    if (busy) return;
    if (key === "cancel") return leave();
    if (key === "Backspace") {
      if (!digits && step === "repeat") {step="new";first="";}
      digits = digits.slice(0,-1);
      return render();
    }
    haptic("soft");
    digits += key;
    render();
    if (digits.length < 4) return;
    busy = true;
    if (!reducedMotion.matches) await new Promise(resolve=>setTimeout(resolve,130));
    const input = digits;
    digits = "";
    try {
      if (step === "current") {current=input;step="new";return render();}
      if (step === "new") {first=input;step="repeat";return render();}
      if (step === "repeat" && first !== input) {
        first="";
        step="new";
        return render(labelFor("Коды не совпали. Попробуйте ещё раз.","PINs differ. Try again."));
      }
      const result = await request("/api/pin",{mode,pin:changing ? current : input,replacement:changing ? input : undefined});
      walletSession = result.session;
      pinAcceptedAt=Date.now();
      saveSession();
      haptic("success");
      armWalletLock();
      leave();
      if (changing) showSheet(labelFor("PIN-код изменён","PIN changed"),[action(labelFor("Готово","Done"),()=>sheet.close(),"primary")]);
    } catch (error) {
      current = first = "";
      step = initial;
      render(error.message);
    } finally {busy=false;}
  }
  function keyboard(event) {
    if (sheet.open || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    if (/^[0-9]$/.test(event.key) || event.key==="Backspace") {
      event.preventDefault();
      press(event.key);
    }
  }
  for (const key of "123456789") keys.append(action(key,()=>press(key),"digit"));
  keys.append(changing ? action(tr("Назад"),()=>press("cancel"),"pin-back") : el("span"),
    action("0",()=>press("0"),"digit"));
  const erase = action("",()=>press("Backspace"),"erase");
  erase.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5h11a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-7-7zM12 9l6 6m0-6-6 6"/></svg>';
  erase.setAttribute("aria-label",labelFor("Стереть","Delete"));
  keys.append(erase);
  document.addEventListener("keydown",keyboard);
  render();
}

// Client preferences and device feedback. No financial values are stored here.
let hapticsOn=preference("haptics","true")==="true";
let onlyFunded=preference("onlyFunded","false")==="true";
let lastPulse=0;
function haptic(type){
  const api=telegram?.HapticFeedback;
  if(!hapticsOn || !api) return;
  if(performance.now()-lastPulse<55 && !["success","error"].includes(type))return;
  try {
    if(telegram.isVersionAtLeast && !telegram.isVersionAtLeast("6.1"))return;
    if(type==="selection")api.selectionChanged();
    else if(type==="success"||type==="error")api.notificationOccurred(type);
    else api.impactOccurred(type);
    lastPulse=performance.now();
  } catch { /* Older WebViews may not expose native feedback. */ }
}

function toast(text,failed=false){
  $(".wallet-toast")?.remove();
  const tip=el("div",text,"wallet-toast");
  tip.setAttribute("role","status");
  tip.classList.toggle("failed",failed);
  const dialog=[...document.querySelectorAll("dialog[open]")].at(-1);
  (dialog||document.body).append(tip);
  dialog?.addEventListener("close",()=>tip.remove(),{once:true});
  haptic(failed?"error":"success");
  setTimeout(()=>tip.remove(),2200);
}

function emptyState(node,icon,title,detail){
  node.classList.add("empty-state");
  node.replaceChildren(glyph(icon),el("strong",title),el("small",detail));
}

const themeChoices=["dark","light","telegram","aurora","sky"];
const themeNames=[labelFor("Тёмная","Dark"),labelFor("Светлая","Light"),"Telegram",labelFor("Сияние","Aurora"),labelFor("Небо","Sky")];
const cardChoices=["Ocean","Graphite","Arctic","Emerald","Amethyst"];
const lockChoices=[0,1,5,15];
let themeMode=preference("theme","dark");
if(themeMode==="sunset"){
  themeMode="sky";
  remember("theme",themeMode);
}
let cardStyle=preference("cardStyle","Ocean");
let lockMinutes=Number(preference("lockMinutes","5"));
if(!lockChoices.includes(lockMinutes))lockMinutes=5;
const themeText=()=>themeNames[themeChoices.indexOf(themeMode)];
const lockText=n=>n?n+labelFor(" мин"," min"):labelFor("Сразу","Immediately");

function landscape(name){
  const ns="http://www.w3.org/2000/svg";
  const svg=document.createElementNS(ns,"svg"),use=document.createElementNS(ns,"use");
  svg.setAttribute("class","landscape");
  svg.setAttribute("viewBox","0 0 400 220");
  svg.setAttribute("preserveAspectRatio","xMidYMid slice");
  svg.setAttribute("aria-hidden","true");
  use.setAttribute("href","#scene-"+name);
  svg.append(use);
  return svg;
}

function applyAppearance(){
  const light=themeMode==="light" || (themeMode==="telegram" && (telegram?.colorScheme||"dark")==="light");
  document.documentElement.classList.toggle("light",light);
  document.body.dataset.card=cardStyle;
  document.documentElement.dataset.theme=themeMode;
  for(const node of document.querySelectorAll(".balance-card,.wallet-face")){
    node.querySelector(".landscape")?.remove();
    if(themeMode==="aurora"||themeMode==="sky")node.prepend(landscape(themeMode));
  }
  $("#appearance-setting small").textContent=themeText();
  $("meta[name=theme-color]").content=light?"#eff4fb":themeMode==="aurora"?"#06151e":themeMode==="sky"?"#0c1026":"#090d15";
}
function appearanceSheet(){
  const themes=adminTabs(themeNames,i=>{
    themeMode=themeChoices[i];
    remember("theme",themeMode);
    applyAppearance();
    palette.hidden=sample.hidden=i>2;
    haptic("selection");
  },themeChoices.indexOf(themeMode));
  themes.className="theme-choices";
  for(const i of [3,4]){
    const button=themes.children[i];
    button.classList.add("theme-scene");
    button.prepend(landscape(themeChoices[i]));
  }
  const palette=el("div",undefined,"palette");
  const sample=el("div",undefined,"card-sample");
  sample.append($(".brand svg").cloneNode(true),el("strong","RunoWallet"),el("span",cardStyle));
  for(const name of cardChoices){
    const swatch=action(name,()=>{
      cardStyle=name;
      remember("cardStyle",name);
      applyAppearance();
      sample.lastChild.textContent=name;
      for(const b of palette.children)b.setAttribute("aria-pressed",String(b===swatch));
      haptic("selection");
    },"swatch");
    swatch.dataset.card=name;
    swatch.setAttribute("aria-pressed",String(name===cardStyle));
    palette.append(swatch);
  }
  palette.hidden=sample.hidden=themeChoices.indexOf(themeMode)>2;
  showSheet(labelFor("Оформление","Appearance"),[themes,sample,palette]);
}

// Only a server-issued session may resume. PIN digits never leave the verification flow.
let pinAcceptedAt=0, resumeTimer;
const sessionOwner=String(window.Telegram?.WebApp?.initDataUnsafe?.user?.id || "");
const resumeKey="runo_session_"+sessionOwner;
function secureSession(method,value){
  return new Promise(resolve=>{
    const timer=setTimeout(()=>resolve(null),1300);
    const done=(error,result)=>{clearTimeout(timer);resolve(error?null:result);};
    try {
      const vault=telegram?.SecureStorage;
      if(!vault || !telegram.isVersionAtLeast?.("9.0"))return done(true);
      if(method==="setItem")vault.setItem(resumeKey,value,done);
      else vault[method](resumeKey,done);
    }catch{done(true);}
  });
}
function forgetSession(){
  clearTimeout(resumeTimer);
  if(!sessionOwner)return;
  try {sessionStorage.removeItem(resumeKey);} catch {}
  try {localStorage.removeItem(resumeKey);} catch {}
  void secureSession("removeItem");
}
function saveSession(){
  if(!sessionOwner || !walletSession)return;
  clearTimeout(resumeTimer);
  const remaining=pinAcceptedAt+lockMinutes*60000-Date.now();
  if(!lockMinutes || remaining<=0)return forgetSession();
  if(!window.crypto?.randomUUID)return forgetSession();
  const marker=crypto.randomUUID();
  const payload=JSON.stringify({owner:sessionOwner,marker,issued:pinAcceptedAt,minutes:lockMinutes,token:walletSession});
  // A non-secret marker invalidates older records even if native deletion is interrupted.
  try {localStorage.setItem(resumeKey,marker);} catch {return;}
  try {sessionStorage.setItem(resumeKey,payload);} catch {}
  void secureSession("setItem",payload).then(saved=>{
    if(saved && localStorage.getItem(resumeKey)===marker)sessionStorage.removeItem(resumeKey);
  }).catch(()=>{});
  expireResume(marker,remaining);
}
function expireResume(marker,remaining){
  clearTimeout(resumeTimer);
  resumeTimer=setTimeout(()=>{
    try {if(localStorage.getItem(resumeKey)===marker)forgetSession();} catch {}
  },remaining);
}
async function resumeSession(){
  if(!sessionOwner || !lockMinutes)return;
  try{
    const marker=localStorage.getItem(resumeKey);
    if(!marker)return;
    const raw=await secureSession("getItem");
    if(localStorage.getItem(resumeKey)!==marker || walletSession)return;
    const cached=JSON.parse(raw || sessionStorage.getItem(resumeKey) || "null");
    if(!cached || cached.marker!==marker || cached.owner!==sessionOwner ||
       !Number.isSafeInteger(cached.issued) || cached.minutes!==lockMinutes ||
       typeof cached.token!=="string" || !cached.token)return;
    const elapsed=Date.now()-cached.issued;
    if(elapsed<0 || elapsed>=lockMinutes*60000)return forgetSession();
    walletSession=cached.token;
    pinAcceptedAt=cached.issued;
    expireResume(marker,lockMinutes*60000-elapsed);
  }catch{ /* Missing or inaccessible storage requires the normal PIN flow. */ }
}

let lockTimer,lockDeadline=0;
function lockNow(){
  if(!walletSession)return;
  walletSession="";
  forgetSession();
  document.documentElement.classList.add("relocking");
  location.reload();
}
function armWalletLock(){
  clearTimeout(lockTimer);
  if(!walletSession)return;
  // Immediate means on leaving the app. A foreground session still has an idle limit.
  const delay=(lockMinutes||1)*60000;
  lockDeadline=Date.now()+delay;
  lockTimer=setTimeout(lockNow,delay);
}
function lockSheet(){
  const options=el("div",undefined,"sheet-list");
  for(const n of lockChoices){
    const button=action(lockText(n),()=>{
      lockMinutes=n;
      remember("lockMinutes",String(n));
      saveSession();
      $("#lock-setting small").textContent=lockText(n);
      armWalletLock();
      sheet.close();
      toast(labelFor("Автоблокировка настроена","Auto-lock updated"));
    },"secondary wallet-choice");
    button.setAttribute("aria-current",String(n===lockMinutes));
    options.append(button);
  }
  showSheet(labelFor("Автоблокировка","Auto-lock"),[options,el("p",labelFor(
    "После ввода PIN кошелёк можно открыть повторно в течение выбранного времени. При бездействии он блокируется через тот же интервал. «Сразу» — при сворачивании или через минуту бездействия.",
    "Reopen within the selected time after entering your PIN. The same interval applies to inactivity. Immediately locks on minimize or after one minute idle."),"muted small")]);
}

function setupExperience(){
  applyAppearance();
  telegram?.onEvent?.("themeChanged",applyAppearance);
  $("#lock-setting small").textContent=lockText(lockMinutes);
  const resume=()=>{
    if(!walletSession)return;
    if(lockDeadline && Date.now()>=lockDeadline)return lockNow();
    if(!document.hidden)armWalletLock();
  };
  const away=()=>{if(walletSession && lockMinutes===0)lockNow();};
  for(const type of ["pointerdown","keydown","touchmove","wheel"])document.addEventListener(type,resume,{passive:true,capture:true});
  document.addEventListener("visibilitychange",()=>document.hidden?away():resume());
  window.addEventListener("pagehide",away);
  window.addEventListener("pageshow",resume);
  telegram?.onEvent?.("deactivated",away);
  telegram?.onEvent?.("activated",resume);
  document.addEventListener("click",event=>{
    if(event.target.closest(".setting:not(#haptic-switch),.admin-tab,.filter-chip,.period,.wallet-choice,#visibility,#sort,#search-toggle"))haptic("selection");
    else if(event.target.closest(".quick-actions button,.activity-open,.payout"))haptic("light");
  },true);
  const filter=$("#positive-only");
  filter.title=labelFor("Только с остатком","Hide zero balances");
  filter.setAttribute("aria-label",filter.title);
  filter.setAttribute("aria-pressed",String(onlyFunded));
  filter.onclick=()=>{
    onlyFunded=!onlyFunded;
    filter.setAttribute("aria-pressed",String(onlyFunded));
    remember("onlyFunded",String(onlyFunded));
    drawBalances();
    toast(onlyFunded?filter.title:labelFor("Все активы","All assets"));
  };
  setupHistoryFilters();
  setupPullRefresh();
}

function setupPullRefresh(){
  const indicator=el("div",undefined,"pull-indicator");
  const refreshButton=$("#wallet-refresh");
  refreshButton.title=labelFor("Обновить","Refresh");
  refreshButton.setAttribute("aria-label",refreshButton.title);
  refreshButton.onclick=()=>refresh(false);
  indicator.setAttribute("role","status");
  indicator.setAttribute("aria-label",labelFor("Обновление","Refreshing"));
  indicator.append(glyph("refresh"));
  document.body.append(indicator);
  let startY,startX,drag=0,busy=false;
  const allowed=()=>!busy && active && !$("#dashboard").hidden && !document.querySelector("dialog[open]") &&
    (!$("#screen-wallet").hidden || !$("#screen-history").hidden);
  document.addEventListener("touchstart",e=>{
    reset();
    if(!allowed() || scrollY>0 || e.touches.length!==1 || e.target.closest("input,select,textarea,.filter-chips"))return;
    startY=e.touches[0].clientY;
    startX=e.touches[0].clientX;
  },{passive:true});
  function reset(){
    startY=null;
    drag=0;
    if(!busy){
      indicator.className="pull-indicator";
      document.body.classList.remove("pulling");
    }
  }
  document.addEventListener("touchmove",e=>{
    if(startY===null || startY===undefined)return;
    const dy=e.touches[0].clientY-startY;
    if(e.touches.length!==1 || dy<=0 || Math.abs(e.touches[0].clientX-startX)>dy || scrollY>0)return reset();
    if(dy<8){
      drag=0;
      indicator.classList.remove("visible");
      document.body.classList.remove("pulling");
      return;
    }
    if(e.cancelable)e.preventDefault();
    if(drag<82 && dy>=82)haptic("light");
    drag=dy;
    document.body.classList.add("pulling");
    indicator.className="pull-indicator visible";
    indicator.style.setProperty("--turn",(Math.min(drag/82,1)-1)*270+"deg");
  },{passive:false});
  document.addEventListener("touchcancel",reset);
  document.addEventListener("touchend",()=>{
    if(drag<82)return reset();
    refresh(true);
  });
  async function refresh(pulled){
    if(!allowed())return reset();
    busy=true;
    reset();
    refreshButton.disabled=true;
    refreshButton.setAttribute("aria-busy","true");
    if(pulled)indicator.className="pull-indicator visible busy";
    else haptic("light");
    previews.clear();
    try{
      const [pricesOk,updated]=await Promise.all([
        updatePrices(),productionUI?productionUI.refresh():loadOverview(true),
        new Promise(resolve=>setTimeout(resolve,450))
      ]);
      if(!updated)toast(labelFor("Не удалось обновить данные","Refresh failed"),true);
      else if(!pricesOk)toast(labelFor("Кошелёк обновлён, курсы не обновились","Wallet updated, prices unavailable"),true);
      else haptic("success");
    }finally{
      busy=false;
      refreshButton.disabled=false;
      refreshButton.removeAttribute("aria-busy");
      reset();
    }
  }
  // Keep Telegram's header swipe available outside the two scrollable wallet views.
  if(telegram?.isVersionAtLeast?.("7.7")){
    const sync=()=>{
      if(active && !$("#dashboard").hidden && (!$("#screen-wallet").hidden || !$("#screen-history").hidden))
        telegram.disableVerticalSwipes?.();
      else telegram.enableVerticalSwipes?.();
    };
    const observer=new MutationObserver(sync);
    for(const node of [$("#dashboard"),$("#screen-wallet"),$("#screen-history")])observer.observe(node,{attributes:true,attributeFilter:["hidden"]});
  }
}

// Compare today's holdings at two sets of prices, without treating deposits as gains.
const previousRates=new Map();
let snapshots=[];
try{
  const saved=JSON.parse(preference("dailyQuotes","[]"));
  if(Array.isArray(saved)) snapshots=saved.filter(row=>row && row.time>Date.now()/1000-90000);
}catch{}
function saveMarketSnapshot(batch){
  const time=Date.now()/1000;
  snapshots=snapshots.filter(s=>s.time>time-90000);
  if(!snapshots.length || time-snapshots.at(-1).time>=900){
    const rates={};
    for(const [code,q] of Object.entries(batch||{}))if(validQuote(q))rates[code]=[q.time,q.price];
    snapshots.push({time,rates});
    remember("dailyQuotes",JSON.stringify(snapshots));
  }
  for(const s of snapshots)for(const [code,pair] of Object.entries(s.rates||{}))recordBaseline(code,pair);
}
function recordBaseline(code,pair){
  if(!Array.isArray(pair))return;
  const delta=t=>Math.abs(Date.now()/1000-86400-t);
  const old=previousRates.get(code);
  if(delta(pair[0])<=1200 && Number(pair[1])>0 && (!old || delta(old[0])>delta(pair[0])))previousRates.set(code,pair);
}
function recordChartDay(code,points){
  for(const pair of points)recordBaseline(code,pair);
  if(data)renderDayChange(data.balances);
}
function renderDayChange(values){
  const node=$("#market-day");
  node.hidden=true;
  const base=denomination.value;
  const prior=code=>{
    const row=previousRates.get(code);
    return row && Math.abs(Date.now()/1000-86400-row[0])<=1200?Number(row[1]):NaN;
  };
  if(balancesHidden || !data)return;
  let then=0,now=0;
  for(const [code,v] of Object.entries(values)){
    if(!Number(v))continue;
    if(!quote(code) || Date.now()/1000-quote(code).time>120)return;
    then+=Number(v)*prior(code);
    now+=Number(v)*Number(quote(code)?.price);
  }
  if(base!=="USD"){
    if(!quote(base) || Date.now()/1000-quote(base).time>120)return;
    then/=prior(base);
    now/=Number(quote(base)?.price);
  }
  if(!(then>0 && now>0 && Number.isFinite(now-then)))return;
  const change=now-then;
  const cash=new Intl.NumberFormat(locale,{style:"currency",currency:base,maximumFractionDigits:2,signDisplay:"exceptZero"});
  const pct=new Intl.NumberFormat(locale,{style:"percent",maximumFractionDigits:2,signDisplay:"exceptZero"});
  node.textContent=cash.format(change)+" · "+pct.format(change/then)+labelFor(" по курсам за 24 ч"," · 24h price effect");
  node.classList.toggle("loss",change<0);
  node.hidden=false;
}

let lastBalance, balanceFrame;
function paintBalance(node,display,total,complete){
  const base=denomination.value;
  const key=active?.address||productionUI?.account?.currency;
  const prior=lastBalance;
  const safe=complete && key && data && !balancesHidden && /\d/.test(display);
  if(safe && prior?.key===key && prior.base===base && prior.display===display && balanceFrame)return;
  lastBalance=safe?{key,base,total,display}:null;
  cancelAnimationFrame(balanceFrame);
  balanceFrame=null;
  function paint(value){
    const split=value.match(/^(.*)([.,]\d\d[^\d]*)$/);
    if(split)node.replaceChildren(split[1],el("span",split[2]));
    else node.textContent=value;
  }
  const final=balancesHidden?"••••":display;
  node.classList.toggle("compact",final.length>9);
  node.classList.toggle("long",final.length>16);
  node.setAttribute("aria-label",final);
  const same=safe && prior?.key===key && prior.base===base;
  if(!same || prior.total===total || prior.display===display || reducedMotion.matches || document.hidden || $("#screen-wallet").hidden){
    paint(final);
    return;
  }
  const start=performance.now(),delta=total-prior.total;
  node.classList.toggle("compact",Math.max(final.length,prior.display.length)>9);
  node.classList.toggle("long",Math.max(final.length,prior.display.length)>16);
  node.animate([{color:delta>0n?"#70edc8":"#b9dfff",transform:"translateY(2px)"},{color:"#fff",transform:"none"}],
    {duration:620,easing:"ease-out"});
  function step(now){
    const t=Math.max(0,Math.min(1,(now-start)/510));
    if(t===1){
      balanceFrame=null;
      node.classList.toggle("compact",final.length>9);
      node.classList.toggle("long",final.length>16);
      paint(final);updateCard();return;
    }
    const eased=BigInt(Math.round((1-(1-t)**3)*1000000));
    paint(dollars(prior.total+delta*eased/1000000n,base));
    balanceFrame=requestAnimationFrame(step);
  }
  balanceFrame=requestAnimationFrame(step);
}

function setupSendTools(form){
  const {recipient,amount,currency}=form.elements;
  const submit=form.querySelector("[type=submit]");
  const funds=el("small",undefined,"available-funds");
  amount.parentElement.after(funds);
  const max=action(labelFor("Макс.","Max"),()=>{
    amount.value=maximum();
    amount.dispatchEvent(new Event("input",{bubbles:true}));
    haptic("light");
  },"inline-tool");
  function maximum(){
    const raw=String(data?.balances?.[currency.value]??"0");
    if(!/^\d+(\.\d+)?$/.test(raw))return "0";
    // The existing send form accepts two decimals. Never round the spendable amount up.
    const [whole,fraction=""]=raw.split(".");
    const digits=fraction.slice(0,2).replace(/0+$/,"");
    return digits?whole+"."+digits:whole;
  }
  const paste=action("",async()=>{
    try{
      const text=(await navigator.clipboard.readText()).trim();
      if(!recipient.isConnected)return;
      if(!text || text.length>recipient.maxLength || /[\r\n]/.test(text)){
        toast(labelFor("Проверьте адрес в буфере обмена","Check the copied address"),true);
        return;
      }
      recipient.value=text;
      recipient.dispatchEvent(new Event("input",{bubbles:true}));
      haptic("light");
    }catch{
      recipient.focus();
      toast(labelFor("Вставьте адрес через меню поля","Use the field menu to paste"),true);
    }
  },"inline-tool");
  paste.append(glyph("copy"));
  paste.title=labelFor("Вставить из буфера","Paste from clipboard");
  paste.setAttribute("aria-label",paste.title);
  for(const [field,tool] of [[recipient,paste],[amount,max]]){
    const holder=el("div",undefined,"input-tools");
    field.parentElement.after(holder);
    // Keep tools outside the label so a tap cannot activate both controls.
    holder.append(field.parentElement,tool);
  }
  form.syncFunds=()=>{
    const raw=amount.value.trim().replace(",",".");
    const cap=maximum();
    const available=data?.balances?.[currency.value];
    const valid=/^\d+(\.\d{1,2})?$/.test(raw);
    const exceeds=valid && comparableAmount(raw)>comparableAmount(cap);
    max.disabled=productionUI!=null || !Number(cap);
    const invalid=!!raw && (!valid || exceeds || Number(raw)<=0);
    amount.setAttribute("aria-invalid",String(invalid));
    funds.classList.toggle("invalid",invalid);
    const value=balancesHidden?"•••":isEnglish?cap:cap.replace(".",",");
    funds.textContent=available==null?labelFor("Нет доступного остатка","No available balance"):
      (exceeds?labelFor("Недостаточно средств · ","Insufficient funds · "):"")+
      labelFor("Доступно ","Available ")+value+" "+currency.value;
    if(!balancesHidden && available && /^\d+(\.\d+)?$/.test(available) && comparableAmount(String(available))>comparableAmount(cap)){
      funds.textContent=labelFor("Остаток ","Balance ")+String(available)+" "+currency.value+" · "+labelFor("Макс. ","Max ")+value;
      if(exceeds)funds.textContent=labelFor("Недостаточно средств · ","Insufficient funds · ")+funds.textContent;
    }
    submit.disabled=!!productionUI || !available || !raw || invalid || form.hasAttribute("aria-busy");
    return !submit.disabled;
  };
  amount.addEventListener("input",form.syncFunds);
  form.syncFunds();
}

function showAssetChange(graph,code){
  const pair=previousRates.get(code);
  const rate=quote(code);
  if(!pair || !rate || Math.abs(Date.now()/1000-86400-pair[0])>1200 || Date.now()/1000-rate.time>120)return;
  const change=Number(rate.price)/Number(pair[1])-1;
  if(!Number.isFinite(change))return;
  const label=el("small",new Intl.NumberFormat(locale,{style:"percent",maximumFractionDigits:2,signDisplay:"exceptZero"}).format(change),"asset-change");
  label.classList.toggle("loss",change<0);
  label.title=labelFor("Изменение цены в USD за 24 ч","24h price change in USD");
  graph.after(label);
}
