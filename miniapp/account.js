"use strict";
const telegram = window.Telegram?.WebApp;
const node = id => document.getElementById(id);
const labelFor = ru => ru;
function closeOnBackdrop(dialog, close) {
  dialog.addEventListener("click", event => {
    const r=dialog.getBoundingClientRect();
    if (event.target===dialog && (event.clientX<r.left || event.clientX>r.right ||
        event.clientY<r.top || event.clientY>r.bottom)) close();
  });
}

const form=node("request-form"), submit=node("submit"), amount=node("amount"), address=node("destination");
const result=node("result"), check=node("check"), reload=node("reload");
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
  try {
    const row=await request("/api/withdrawals/"+encodeURIComponent(id));
    renderStatus(row);
    if (check.hidden) await refresh();
  } catch {
    message("Сервис временно недоступен","error");
    check.hidden=false;
  } finally {checking=check.disabled=false;validate();}
}
check.onclick=()=>refreshStatus(selected);

function transaction(row) {
  const item=document.createElement("li"), title=document.createElement("strong"), detail=document.createElement("small");
  title.textContent=(types.get(row.type)||"Операция")+" · "+display(row.amount)+" "+row.currency;
  detail.textContent=fmtTime.format(new Date(row.created_at))+" · "+(states.get(row.status)||"Статус не определён");
  item.append(title,detail);
  if (row.withdrawal_id) {
    const button=document.createElement("button");
    button.textContent="Проверить статус";
    button.onclick=()=>refreshStatus(row.withdrawal_id);
    item.append(button);
  }
  return item;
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
  let hint="";
  if (account && !ready) hint="Вывод со счёта сейчас недоступен.";
  else if (!retry && data.amount && !units) hint="Введи сумму больше нуля, до 6 знаков после запятой.";
  else if (!retry && ready && units && units>usdtUnits(account.available)) hint="Недостаточно средств.";
  node("availability").textContent=hint;
  submit.textContent=busy?"Отправляем…":retry?"Повторить ту же заявку":"Оставить заявку";
  submit.disabled=!ready||busy||loading||checking||Boolean(hint)||!units||
    !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(data.requisites);
}

async function refresh() {
  if (loading || busy) return;
  loading=reload.disabled=true;
  const diagnostics=node("diagnostics");
  diagnostics.hidden=true;
  diagnostics.textContent="";
  validate();
  try {
    const next=await request("/api/account");
    const rows=next.items.map(transaction);
    node("available").textContent=display(next.available)+" "+next.currency;
    node("locked").textContent="Зарезервировано · "+display(next.locked)+" "+next.currency;
    node("operations").replaceChildren(...rows);
    if (!rows.length) node("operations").textContent="Операций пока нет";
    if (next.diagnostics) {
      diagnostics.textContent="Админ · Загрузка баланса и истории за "+next.diagnostics.overview_ms+" мс";
      diagnostics.hidden=false;
    }
    account=next;
    node("error").textContent="";
  } catch (error) {
    account=null;
    node("available").textContent="—";
    node("locked").textContent="";
    node("operations").replaceChildren();
    node("error").textContent=error.status===401||error.status===403?
      error.message:"Сервис временно недоступен";
  } finally {loading=reload.disabled=false;validate();}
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
      message("Сервис временно недоступен","error");
    }
  } finally {
    busy=false;
    validate();
  }
  await refresh();
};

reload.onclick=refresh;
telegram?.ready();
telegram?.expand();
refresh();
document.addEventListener("visibilitychange",()=>{
  if (!document.hidden) refresh();
});
