"use strict";

function productionDashboard(mode) {
  const node = id => document.getElementById(id);
  const unavailable = labelFor("Сервис временно недоступен","Service temporarily unavailable");
  supportUrl=mode.support_url;
  active={label:telegram?.initDataUnsafe?.user?.first_name || tr("Кошелёк")};
  for (const id of ["dashboard","navigation","settings","operations","withdraw"]) node(id).hidden=false;
  for (const id of ["change-pin","card-copy","card-qr","history"]) node(id).hidden=true;
  node("wallet-name").textContent=active.label;
  node("wallet-picker").setAttribute("aria-label",tr("Кошелёк"));
  if (mode.admin) {
    node("admin").hidden=false;
    node("admin").onclick=()=>showSheet(tr("Админ-панель"),[el("p",node("diagnostics").textContent || unavailable)]);
  }
  announce(notice,"");
  showScreen("wallet");
  const form=node("request-form"), submit=node("submit"), amount=node("amount"), address=node("destination");
  const result=node("result"), check=node("check");
  const states=new Map([["pending","В обработке"],["processing","В обработке"],
    ["paid","Выплачено"],["rejected","Отклонено"],["confirmed","Подтверждено"]]);
  const types=new Map([["deposit","Пополнение"],["withdrawal","Вывод"],["transfer","Перевод"]]);
  const display = s => s.replace(".",",");
  let account=null, busy=false, loading=false, checking=false, pending=null, selected="";
  const fmtTime = new Intl.DateTimeFormat("ru-RU",{dateStyle:"short",timeStyle:"short"});

  async function request(path, options={}) {
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(), 22000);
    try {
      const response=await fetch(path,{...options,signal:controller.signal,cache:"no-store",
        headers:{"X-Telegram-Init-Data":telegram?.initData||"",...options.headers}});
      const data=await response.json();
      if (!response.ok) {
        const error=new Error(data.error||"Запрос не выполнен.");
        error.status=response.status;
        throw error;
      }
      return data;
    } finally {clearTimeout(timer);}
  }

  function message(text, state="") {
    result.dataset.state=state;
    result.textContent=text;
  }

  function renderStatus(row, newlyCreated=false) {
    selected=row.withdrawal_id;
    const processing=row.status==="pending" || row.status==="processing";
    check.hidden=!processing;
    let text=states.get(row.status);
    if (newlyCreated && processing) text="Заявка на вывод принята. Вывод обрабатывает оператор";
    message(text+(row.updated_at?" · "+fmtTime.format(new Date(row.updated_at)):""), row.status);
  }

  async function refreshStatus(id) {
    if (!id || busy || checking) return;
    checking=check.disabled=true;
    selected=id;
    showScreen("exchange");
    try {
      const row=await request("/api/withdrawals/"+encodeURIComponent(id));
      renderStatus(row);
      if (check.hidden) await refresh();
    } catch {
      message(unavailable,"error");
      check.hidden=false;
    } finally {checking=check.disabled=false;validate();}
  }
  check.onclick=()=>refreshStatus(selected);

  function transaction(row) {
    const title=types.get(row.type)||"Операция";
    const date=new Date(row.created_at);
    const amount=(balancesHidden?"•••":display(row.amount))+" "+row.currency;
    const state=states.get(row.status)||"Статус не определён";
    const open=()=>{
      const box=el("div",undefined,"receipt review-receipt");
      box.append(el("strong",amount),el("p",state));
      receiptLine(box,labelFor("Дата и время","Date and time"),date.toLocaleString(locale));
      if(row.recipient)receiptLine(box,tr("Получатель"),row.recipient);
      finishReceipt(box,title,row.id??row.transaction_id??row.withdrawal_id);
      const content=[box];
      if(row.withdrawal_id)content.push(action("Проверить статус",()=>{
        sheet.close();
        refreshStatus(row.withdrawal_id);
      }));
      showSheet(title,content);
    };
    const direction=row.type==="deposit"?"in":row.type==="withdrawal"?"out":row.direction;
    return historyEntry({date,title,amount,caption:el("small",state),open,
      meta:{kind:row.type==="withdrawal"?"review":direction||"transfer",currency:row.currency,amount:row.amount,
        status:row.status,direction:["confirmed","paid"].includes(row.status)?direction:null},
      icon:row.type==="deposit"?"in":row.type==="withdrawal"?"withdraw":"out"});
  }

  function usdtUnits(value) {
    if (!/^(0|[1-9][0-9]{0,27})(\.[0-9]{1,6})?$/.test(value)) return null;
    const [whole,fraction=""]=value.split(".");
    return BigInt(whole+fraction.padEnd(6,"0"));
  }
  function draft() {
    return {amount:amount.value.trim().replace(",","."),currency:"USDT",
      method:"usdt_trc20",requisites:address.value.trim()};
  }
  function validate() {
    const ready=account?.active && account.currency==="USDT";
    form.hidden=!ready;
    const data=draft(), units=usdtUnits(data.amount);
    const retry=Boolean(pending);
    amount.readOnly=address.readOnly=retry||busy;
    let hint=account?"":loading?tr("Загружаем данные…"):unavailable;
    if (!account) {
      node("availability").textContent=hint;
      submit.disabled=true;
      return;
    }
    if (!ready) hint="Вывод со счёта сейчас недоступен.";
    else if (!retry && data.amount && !units) hint="Введи сумму больше нуля, до 6 знаков после запятой.";
    else if (!retry && ready && units && units>usdtUnits(account.available)) hint="Недостаточно средств.";
    node("availability").textContent=hint;
    submit.textContent=busy?"Отправляем…":retry?"Повторить ту же заявку":"Оставить заявку";
    submit.disabled=!ready||busy||loading||checking||Boolean(hint)||!units||
      !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(data.requisites);
  }

  function renderHistory(){
    renderTimeline(node("operations"),(account?.items || []).map(transaction));

  }

  async function refresh() {
    if (loading || busy) return;
    loading=true;
    if(!account)node("dashboard").classList.add("loading-wallet");
    validate();
    let errorText="";
    try {
      account=await request("/api/account");
      data={balances:{[account.currency]:account.available}};
    } catch (error) {
      account=null;
      data=undefined;
      errorText=[401,403].includes(error.status)?error.message:unavailable;
    } finally {loading=false;node("dashboard").classList.remove("loading-wallet");}
    node("diagnostics").textContent=mode.admin && account?.diagnostics ?
      "Админ · Загрузка баланса и истории за "+account.diagnostics.overview_ms+" мс" : "";
    for (const id of ["overview-status","history-status"]) {
      if (errorText) recovery(node(id),errorText,refresh);
      else announce(node(id),"");
    }
    drawBalances();
    renderHistory();
    validate();
    return !!account;
  }

  form.oninput=validate;
  form.onsubmit=async event=>{
    event.preventDefault();
    validate();
    if (submit.disabled) return;
    pending ??= {key:crypto.randomUUID(),body:JSON.stringify(draft())};
    busy=true;
    check.hidden=true;
    validate();
    message("");
    try {
      const row=await request("/api/withdrawals",{method:"POST",body:pending.body,
        headers:{"Content-Type":"application/json","Idempotency-Key":pending.key}});
      pending=null;
      form.reset();
      renderStatus(row,true);
    } catch(error) {
      if (error.status===400 || error.status===422 || error.status===409) {
        pending=null;
        message(error.message,"error");
      } else {
        message(unavailable,"error");
      }
    } finally {
      busy=false;
      validate();
    }
    await refresh();
  };

  node("empty-history").hidden=true;
  return {refresh,renderHistory,get account(){return account;}};
}
