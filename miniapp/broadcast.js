function mailWindow(admin) {
  const title=admin?"Рассылки":"Подписки";
  const url=admin?"/api/admin/broadcasts":"/api/subscriptions";
  const dlg=el("dialog",undefined,"sheet mail-window");
  dlg.setAttribute("aria-label",title);
  const head=el("div",undefined,"sheet-head"), body=el("div",undefined,"mail-body");
  const footer=el("div",undefined,"mail-actions"), error=el("p","","mail-error");
  error.setAttribute("role","alert");
  const topics={all:"Все подписчики",news:"Новости",rates:"Курсы",service:"Сервис"};
  const labels={photo:"Фото",animation:"GIF",video:"Видео",text:"Текст"};
  const date=t=>new Date(t*1000).toLocaleString("ru-RU",{dateStyle:"short",timeStyle:"short"});
  const card=(...nodes)=>{const box=el("div",undefined,"mail-card");box.append(...nodes);return box;};
  let info, draft, due="", pending=false;
  function button(text,run,style="secondary"){
    return action(text,async()=>{
      if(pending)return;
      pending=true;
      error.remove();
      try{await run();}
      catch(e){error.textContent=e.message;footer.prepend(error);}
      finally{pending=false;}
    },style);
  }
  const main=(text,run)=>button(text,run,"primary");
  function page(name,back){
    const close=action("×",()=>dlg.close(),"icon-button");
    close.setAttribute("aria-label","Закрыть");
    head.replaceChildren();
    if(back){
      const prev=button("‹",back,"icon-button");
      prev.setAttribute("aria-label","Назад");
      head.append(prev);
    }
    head.append(el("h2",name),close);
    body.replaceChildren();
    footer.replaceChildren();
    body.scrollTop=0;
  }
  function toggle(label,checked,change){
    const row=el("label",label,"mail-choice");
    const input=el("input");
    input.type="checkbox";
    input.checked=checked;
    input.onchange=()=>change(input.checked);
    row.append(input);
    return row;
  }
  function stats(values){
    const box=el("div",undefined,"mail-stats");
    for(const [name,n] of Object.entries(values)){
      const cell=el("div");
      cell.append(el("strong",String(n)),el("small",name));
      box.append(cell);
    }
    return box;
  }
  function report(job){
    const s=job.stats;
    const total=Object.values(s).reduce((a,b)=>a+b,0);
    const left=(s.pending||0)+(s.sending||0);
    const state=job.cancelled?"Остановлена":!left?"Завершена":job.due*1000>Date.now()?"Запланирована":"Отправляется";
    const progress=el("progress");
    progress.max=total;progress.value=total-left-(s.cancelled||0);
    const details=el("details");
    details.append(el("summary",job.title),stats({"Отправлено":s.sent||0,"Отказ в доступе":s.blocked||0,
      "Ошибки":s.failed||0,"Пропущено":(s.skipped||0)+(s.cancelled||0),"Не подтверждено":s.unknown||0}));
    const box=card(el("strong",state+" · "+progress.value+" из "+total),el("small",topics[job.topic]+" · "+date(job.due)),progress,details);
    if(s.pending)box.append(button("Остановить",()=>{
      page("Остановка",home);
      body.append(card(el("strong",job.title),el("p","Уже отправленные сообщения останутся в чатах.")));
      footer.append(main("Остановить рассылку",async()=>{await request(url,{op:"cancel",id:job.id});await home();}));
    }));
    return box;
  }
  async function home(){
    page(title);
    const loading=el("p","Загрузка…");
    body.append(loading);
    info=await request(url);
    if(!loading.isConnected)return;
    loading.remove();
    if(!admin){
      const selected=new Set(info.topics);
      const group=card(el("strong","Сообщения от RunoWallet"));
      for(const key of ["news","rates","service"])group.append(toggle(topics[key],selected.has(key),on=>on?selected.add(key):selected.delete(key)));
      body.append(group,el("p","Выберите темы и нажмите /start в чате бота, чтобы получать сообщения. Для отписки снимите все отметки. Уведомления об операциях сохранятся."));
      footer.append(main("Сохранить",async()=>{
        await request(url,{topics:[...selected]});
        dlg.close();toast("Подписки сохранены");
      }));
      return;
    }
    const c=info.counts;
    body.append(card(el("strong","Подписчики · "+c.all),stats({"Новости":c.news,"Курсы":c.rates,"Сервис":c.service})));
    if(info.draft.kind)body.append(button("Продолжить черновик · "+labels[info.draft.kind],()=>compose(info.draft)));
    const row=el("div",undefined,"mail-meta");
    row.append(el("h3","История"),button("Обновить",home));
    body.append(row);
    if(!info.jobs.length)body.append(el("p","Здесь появятся запланированные рассылки и отчёты об отправке."));
    body.append(...info.jobs.map(report));
    footer.append(main("Создать рассылку",()=>compose({kind:"text",text:"",topic:"all",open:true,support:true})));
  }
  function compose(value){
    draft={...value,imported:!!value.source};
    due="";
    edit();
  }
  function edit(){
    page("Сообщение",home);
    const text=el("textarea");
    text.placeholder="Что нового в RunoWallet?";
    text.maxLength=4096;text.value=draft.text;
    const count=el("small");
    text.oninput=()=>{draft.text=text.value;count.textContent=text.value.length+" / 4096";};
    text.oninput();
    const tools=el("div",undefined,"mail-meta");
    tools.append(button("+ Имя",()=>{
      text.setRangeText("{name}",text.selectionStart,text.selectionEnd,"end");
      text.oninput();text.focus();
    }),count);
    if(draft.imported)body.append(card(el("strong","Из Telegram · "+labels[draft.kind]),el("p",draft.text||"Без подписи"),
      el("small","Файл и форматирование видны в пробном сообщении.")));
    else body.append(card(text,tools));
    const help=el("details");
    help.append(el("summary","Фото, GIF или видео"),el("p","В чате бота отправьте /broadcast, затем одно сообщение с файлом и подписью. Вернитесь сюда и загрузите черновик."),
      button("Загрузить из бота",async()=>{
        info=await request(url);
        if(!info.draft.source)throw Error("Сначала отправьте файл боту через /broadcast.");
        compose(info.draft);
      }));
    body.append(card(help),card(el("strong","Кнопки под сообщением"),
      toggle("Открыть RunoWallet",draft.open,on=>draft.open=on),
      toggle("Поддержка",draft.support,on=>draft.support=on)));
    footer.append(button("Сохранить черновик",async()=>{await request(url,{...draft,op:"save"});await home();}),
      main("Далее · Получатели",()=>{
        if(!draft.imported&&!draft.text.trim())throw Error("Введите текст сообщения.");
        audience();
      }));
  }
  function audience(){
    page("Получатели",edit);
    const options=el("div",undefined,"mail-options");
    for(const [key,label] of Object.entries(topics)){
      const pick=button(label,()=>{draft.topic=key;audience();});
      pick.append(el("strong",String(info.counts[key])));
      pick.setAttribute("aria-pressed",String(key===draft.topic));
      options.append(pick);
    }
    const time=el("input");time.type="datetime-local";time.value=due;
    body.append(card(el("strong","Аудитория"),options,el("small","Только подписчики. Один человек получит одно сообщение.")),
      card(el("strong","Время отправки"),time,el("small","Оставьте поле пустым для отправки сразу. Часовой пояс — "+Intl.DateTimeFormat().resolvedOptions().timeZone)));
    time.setAttribute("aria-label","Дата и время отправки");
    const clear=button("Сбросить время",()=>{time.value=due="";clear.hidden=true;});
    clear.hidden=!due;
    time.oninput=()=>{due=time.value;clear.hidden=!due;};
    time.after(clear);
    footer.append(main("Проверить сообщение",preview));
  }
  function preview(){
    const when=due?Math.floor(new Date(due).getTime()/1000):0;
    if(due&&!(when>Date.now()/1000))throw Error("Укажите будущее время.");
    page("Проверка",audience);
    const sample=el("div",undefined,"mail-preview");
    const article=el("article");
    article.append(el("b","RunoWallet"));
    if(draft.kind!=="text")article.append(el("b",labels[draft.kind]+" · вложение"));
    article.append(draft.imported?draft.text:draft.text.replaceAll("{name}",telegram?.initDataUnsafe?.user?.first_name||"друг"));
    sample.append(article);
    if(draft.open)sample.append(el("span","Открыть RunoWallet"));
    if(draft.support)sample.append(el("span","Поддержка"));
    sample.append(el("span","Отписаться"));
    const hint=el("p","Сначала проверьте сообщение в личном чате бота. Получателям оно пока не уйдёт.");
    body.append(sample,card(el("strong",topics[draft.topic]+" · "+info.counts[draft.topic]),el("p",when?date(when):"Сразу после подтверждения")),hint);
    const test=main("Отправить себе",async()=>{
      test.disabled=true;
      let result;
      try{result=await request(url,{op:"test",...draft});}finally{test.disabled=false;}
      if(!test.isConnected)return;
      const {count,proof}=result;
      hint.remove();
      const send=main((when?"Запланировать":"Отправить")+" · "+count,async()=>{
        send.disabled=true;
        try{
          await request(url,{op:"confirm",proof,count,due:when});
          await home();
        }finally{send.disabled=false;}
      });
      send.disabled=!count;
      footer.replaceChildren(el("small",count?"Пробное сообщение отправлено вам. Подтвердите отправку подписчикам.":"Нет подписчиков по выбранной теме."),send);
    });
    footer.append(test);
  }
  dlg.append(head,body,footer);
  dlg.onclose=()=>dlg.remove();
  document.body.append(dlg);
  dlg.showModal();
  home().catch(e=>{body.replaceChildren(el("p",e.message,"mail-error"),button("Повторить",home));});
}
