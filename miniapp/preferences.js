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
    const glyph = el("span",undefined,"icon i-"+icon);
    button.append(glyph,el("span",text));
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
  line(view,"chart-no-axes-combined",labelFor("Стоимость активов","Asset currency"),()=>chooseOption(denomination),"currency-setting");
  line(view,"layout-grid",labelFor("Язык","Language"),()=>chooseOption(languageMenu),"language-setting");
  const tools = group();
  line(tools,"activity",tr("Курсы валют"),showRates);
  line(tools,"percent",tr("Комиссии"),fees);
  line(tools,"headphones",tr("Поддержка"),support);
  const account = group();
  line(account,"wallet",tr("Мои кошельки"),()=>accountSheet(tr("Мои кошельки")));
  line(account,"settings",labelFor("Изменить PIN-код","Change PIN"),()=>enterPin("change"),"change-pin");
  document.body.classList.toggle("winter",preference("winter","false")==="true");
  line(account,"layout-grid",labelFor("Новогоднее оформление","Holiday theme"),e=>{
    const enabled = document.body.classList.toggle("winter");
    remember("winter",String(enabled));
    e.currentTarget.setAttribute("aria-checked",String(enabled));
  },"winter-switch",document.body.classList.contains("winter"));
  syncChoices();
}

function reviewReceiptBadge(checked) {
  return el("b",checked?labelFor("Сверено","Reviewed"):labelFor("На сверке","Pending review"),
    "review-stage "+(checked?"stage-2":"stage-0"));
}

function transactionDetail(op) {
  const box = el("div",undefined,"receipt");
  const incoming = op.direction === "in";
  const title = op.swap ? tr("Обмен") : op.reversal ? labelFor("Отмена операции","Reversal") :
    !op.source ? tr("Начисление") : !op.recipient ? tr("Списание") :
    incoming ? labelFor("Получено","Received") : labelFor("Отправлено","Sent");
  const value = balancesHidden ? "••••" : (incoming ? "+" : "−")+formatAmount(op.amount);
  const sum = el("strong",value+" "+op.currency);
  sum.dataset.direction = op.direction;
  box.append(sum,el("p",op.reversed ? tr("Отменена") : tr("Выполнено")),
    el("small",new Date(op.created_at).toLocaleString(locale)+" · "+Intl.DateTimeFormat().resolvedOptions().timeZone));
  if (op.received) {
    box.append(el("strong","+"+(balancesHidden?"••••":formatAmount(op.received))+" "+op.target),
      el("p",tr("Комиссия")+" · "+(balancesHidden?"••••":formatAmount(op.fee))+" "+op.currency));
    showSheet(title,[box]);
    return;
  }
  for (const [label,name,address] of [[tr("Отправитель"),op.from,op.source],[tr("Получатель"),op.to,op.recipient]]) {
    box.append(el("p",label+" · "+(name ? "@"+name : tr("Система"))));
    if (address) box.append(el("code",address));
  }
  box.append(el("p",tr("Комиссия")+" · "+formatAmount(op.fee)+" "+op.currency));
  if(incoming && op.receipt_review && !op.reversed){
    const checked=op.receipt_review==="checked";
    const source=el("div",undefined,"first-receipt");
    const heading=el("div",labelFor("Первое поступление","First receipt"),"receipt-heading");
    heading.append(reviewReceiptBadge(checked));
    source.append(heading,el("p",checked
      ? labelFor("Источник сверен по журналу операций.","The source was reviewed against the ledger.")
      : labelFor("Сверка источника не блокирует средства.","Reviewing the source does not place a hold on funds.")));
    if (supportUrl) source.append(action(labelFor("Написать в поддержку","Contact support"),()=>support()));
    box.classList.add("with-review");
    box.append(source);
  }
  showSheet(title,[box]);
}

function enterPin(mode) {
  const panel = $("#pin-panel");
  const changing = mode === "change";
  const initial = changing ? "current" : mode === "setup" ? "new" : "unlock";
  let step = initial, digits = "", current = "", first = "", busy = false;
  const titles = {
    unlock:labelFor("Введи PIN-код","Enter PIN"),current:labelFor("Текущий PIN-код","Current PIN"),
    new:labelFor("Создай PIN-код","Create a PIN"),repeat:labelFor("Повтори PIN-код","Confirm PIN")
  };
  const title = el("h2",titles[step]);
  const status = el("p","","pin-status");
  status.setAttribute("role","status");
  const dots = el("div",undefined,"pin-dots");
  const keys = el("div",undefined,"pin-keys");
  const logo = el("div",undefined,"pin-gem");
  logo.append($(".brand svg").cloneNode(true));
  const sequence=changing ? ["current","new","repeat"] : ["new","repeat"];
  const progress=el("div",undefined,"pin-steps");
  if(mode!=="unlock")for (const stage of sequence)progress.append(el("i"));
  const heading=el("div",undefined,"pin-heading");
  heading.append(title,status);
  for (let i=0;i<4;i++) dots.append(el("i"));
  panel.replaceChildren(logo,progress,heading,dots,keys,el("p",labelFor("Не сообщай PIN даже поддержке","Never share your PIN, even with support"),"muted small"));
  $("#dashboard").hidden = $("#navigation").hidden = $("#settings").hidden = true;
  panel.hidden = false;
  window.scrollTo(0,0);
  function render(error="") {
    const changed=title.textContent!==titles[step];
    title.textContent = titles[step];
    status.textContent = error || ({
      unlock:labelFor("Вход в PiccoWallet","Sign in to PiccoWallet"),
      current:labelFor("Подтверди смену кода","Confirm your current PIN"),
      new:labelFor("4 цифры для всех твоих кошельков","4 digits for all your wallets"),
      repeat:labelFor("Введи те же 4 цифры ещё раз","Enter the same 4 digits again")
    })[step];
    [...progress.children].forEach((bar,i)=>bar.classList.toggle("done",i<=sequence.indexOf(step)));
    if(changed && !reducedMotion.matches)heading.animate([{opacity:0,transform:"translateY(6px)"},{opacity:1,transform:"none"}],{duration:225});
    status.classList.toggle("invalid",!!error);
    [...dots.children].forEach((dot,i)=>dot.classList.toggle("filled",i<digits.length));
    if (error && !reducedMotion.matches) dots.animate([0,-7,7,-4,4,0].map(x=>({transform:"translateX("+x+"px)"})),{duration:270});
  }
  function leave() {
    document.removeEventListener("keydown",keyboard);
    digits = current = first = "";
    panel.hidden = true;
    panel.replaceChildren();
    if (changing) $("#dashboard").hidden = $("#navigation").hidden = $("#settings").hidden = false;
    else start();
  }
  async function press(key) {
    if (busy) return;
    if (key === "cancel") return leave();
    if (key === "Backspace") {
      if (!digits && step === "repeat") {step="new";first="";}
      digits = digits.slice(0,-1);
      return render();
    }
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
        return render(labelFor("Коды не совпали. Введи заново.","PINs differ. Try again."));
      }
      const result = await request("/api/pin",{mode,pin:changing ? current : input,replacement:changing ? input : undefined});
      walletSession = result.session;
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
