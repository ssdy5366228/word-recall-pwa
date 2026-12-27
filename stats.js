// Word Recall 6.3: observations live beside the day they describe. No retroactive scores.
const wrClock = {
  at: null, lastInput: 0, segment: '', current: null, hold: '', audio: new Set(),
  idleMs: 180000, lastSave: 0
};
function wrCheckpoint() {
  if (!appLocked && !reviewSubmitting && typeof requestCheckpoint === 'function') requestCheckpoint();
}
function wrCurrentCard() {
  if (document.hidden || !state?.days || appLocked) return null;
  const view = document.querySelector('#review.active,#wrongbook.active,#add.active')?.id;
  if (!view) return null;
  if (view === 'add') return {id:'', pass:'录入', mode:'add', before:'', kind:'answer'};
  const wrong = view === 'wrongbook';
  const s = wrong ? wrongBookSession : reviewSession;
  if (!s || s.completed || s.roundCompleted || !s.queueIds?.length) return null;
  if (!wrong && document.getElementById('reviewBox')?.classList.contains('hidden')) return null;
  const id = getSessionBatch(s).item?.id;
  if (!id) return null;
  const mode = wrong ? 'wrong' : reviewContext.type === 'batch' ? 'batch' : normalReviewMode==='again'?'weak':normalReviewMode;
  return {
    id, pass:s.phase===1?'英→中':'中→英', mode, before:getWrongEntry(id)?.step || '',
    kind:wrClock.audio.size?'audio':s.showAnswer?'check':'answer'
  };
}
// Keep intervals, not keystrokes. Cross midnight by the user's local calendar.
function wrInterval(a,b,context,segment) {
  if (!(b>a) || !Number.isFinite(b-a)) return;
  while (a<b) {
    const midnight = new Date(a);
    midnight.setHours(24,0,0,0);
    const end = Math.min(b,+midnight);
    if (!(end>a)) break;
    const day = dayData(formatDate(new Date(a)));
    const parts = day.segments ??= [], samples = day.focus ??= [];
    let part = parts.at(-1);
    if (!part || part.session!==segment) {
      part = {session:segment,start:a,end:a,seconds:0,closed:'最近活动'};
      parts.push(part);
    }
    const delta = (end-a)/1000;
    const prev = samples.at(-1);
    if (prev?.session===segment && prev.end===a && Object.keys(context).every(k=>context[k]===prev[k])) {
      prev.end=end; prev.seconds=(end-prev.at)/1000;
    } else samples.push({...context,session:segment,at:a,end,seconds:delta});
    part.end=end;
    if (context.kind==='answer'||context.kind==='check') {
      part.seconds+=delta;
      day.seconds=(day.seconds||0)+delta;
    }
    if (end===+midnight) part.closed='日界分段';
    a=end;
  }
}
function wrTimerFlush(now=Date.now()) {
  if(trialOn('timer'))return tFlush()
  const c=wrClock;
  if (!Number.isFinite(now) || c.at==null || !c.current) return;
  if (now<c.at) { c.at=null; c.hold='时钟变化'; return; }
  const until=Math.max(c.at,Math.min(now,c.lastInput+c.idleMs));
  wrInterval(c.at,until,c.current,c.segment);
  if (now>until) {
    // A long untouched page is not reliable evidence of learning.
    wrInterval(until,Math.min(now,until+86400000),{...c.current,kind:'unknown'},c.segment);
    c.hold='超过 3 分钟无交互'; c.at=null;
  } else c.at=now;
}
function wrTimerStop(reason,hold=false,now=Date.now()) {
  const c=wrClock;
  if (c.at!=null) {
    wrTimerFlush(now);
    const last=state.days[formatDate(new Date(now))]?.segments?.at(-1);
    if (last?.session===c.segment) last.closed=reason;
    c.at=null; wrCheckpoint();
  }
  c.current=null;
  if (hold) c.hold=reason;
}
function wrTimerPaint() {
  const section=document.querySelector('#review.active,#wrongbook.active,#add.active');
  if (!section || !state?.days) return;
  let box=section.querySelector('.wr-clock');
  if (!box) {
    box=document.createElement('div'); box.className='wr-clock small';
    box.innerHTML='<div class="button-row wrap"><span aria-live="off"></span><button type="button" class="btn small-btn" data-clock="toggle"></button><button type="button" class="btn small-btn" data-clock="end">结束</button></div>';
    section.prepend(box);
    box.onclick=ev=>{
      const action=ev.target.dataset.clock;
      if (!action || reviewSubmitting || appLocked) return;
      if (action==='end') wrTimerStop('已结束',true);
      else if (wrClock.at!=null) wrTimerStop('已暂停',true);
      else wrClock.hold='';
      wrTimerView();
    };
  }
  const s=state.days[todayStr()]?.seconds||0;
  box.querySelector('span').textContent=(wrClock.at!=null?'计时中':wrClock.hold||'无进行中题目')+' · 今日 '+Math.floor(s/60)+'分'+Math.floor(s%60)+'秒';
  const button=box.querySelector('[data-clock="toggle"]');
  button.textContent=wrClock.at!=null?'暂停':wrClock.hold&&wrClock.hold!=='已结束'?'继续':'开始';
  button.disabled=!wrClock.current&&!wrCurrentCard();
}
function wrTimerView(now=Date.now()) {
  if(trialOn('timer'))return tView()
  if (!state?.days || appLocked) return;
  const c=wrClock, card=wrCurrentCard();
  if (!card) { wrTimerStop('离开或完成',false,now); wrTimerPaint(); return; }
  if (c.at!=null) wrTimerFlush(now);
  if (!c.hold) {
    if (c.at==null) {
      c.segment=uuid(); c.lastInput=now; c.lastSave=now;
    }
    c.current=card; c.at=now;
  }
  wrTimerPaint();
}
function tick(now=Date.now()) {
  if (trialOn('timer') || wrClock.at==null || reviewSubmitting || appLocked) return;
  wrTimerFlush(now);
  wrClock.lastInput=now;
}
function wrAudioWait(detail) {
  if(trialOn('timer'))return tAudio(detail)
  const c=wrClock;
  if (c.at!=null && !reviewSubmitting) wrTimerFlush();
  if (detail.phase==='start') c.audio.add(detail.id); else c.audio.delete(detail.id);
  if (c.current && c.at!=null && !reviewSubmitting) c.current=wrCurrentCard()||c.current;
}
if (typeof document!=='undefined' && typeof window!=='undefined') {
  for (const name of ['pointerdown','keydown','input']) document.addEventListener(name,()=>tick(),true);
  document.addEventListener('click',()=>{
    if (!reviewSubmitting&&state?.days&&!appLocked) wrTimerView();
  });
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden) {
      if(trialOn('timer')){tStop('后台暂停',true);if(timer2.save)timer2.save.until??=performance.now();return}
      wrClock.audio.clear();
      if (wrClock.at!=null) wrTimerStop('后台暂停',true);
    } else if (!appLocked && !reviewSubmitting && state?.days) {
      wrTimerView(); renderDashboard();
    }
  },true);
  window.addEventListener('pagehide',()=>{if(trialOn('timer')){tStop('离开页面',true);if(timer2.save)timer2.save.until??=performance.now()}else if(wrClock.at!=null)wrTimerStop('离开页面',true)},true);
  window.addEventListener('wr-audio',e=>wrAudioWait(e.detail));
  if (typeof window.setInterval==='function') window.setInterval(()=>{
    if (trialOn("timer")||wrClock.at==null||document.hidden||appLocked||reviewSubmitting) return;
    const now=Date.now();
    wrTimerFlush(now); wrTimerPaint();
    if (now-wrClock.lastSave>=30000||wrClock.at==null) {
      wrClock.lastSave=now; wrCheckpoint();
    }
  },5000);
}

function percent(n,d){return d?(100*n/d).toFixed(1)+'%':'—'}
function uniq(a){return new Set(a.map(x=>x.id)).size}
function wrRate(n,d){return d?n+'/'+d+' ('+percent(n,d)+')':'— / 0'}
function wrSummary(events){
  const result={Easy:0,Good:0,Hard:0,Again:0,noHint:0,noHintGood:0,noHintOk:0,unknown:0,spelling:0,mismatch:0};
  for(const e of events){
    if (!wrValid(e)) continue;
    result[e.r]++;
    if(e.hint1===false&&e.hint2===false) {
      result.noHint++;
      if(e.r==='Good')result.noHintGood++;
      if(wrOk(e))result.noHintOk++;
    } else if(e.hint1==null||e.hint2==null)result.unknown++;
    if(e.spelling)result.spelling++;
    if(e.inputMismatch)result.mismatch++;
  }
  return result;
}
// Schema 8 could rebuild a queue and pair the *second* phase-1 attempt.
// Retain the corrected settlement; take earliest direction evidence in log order.
// Schema 9 uses linked operation IDs, including when the two directions span midnight.
function wrFirst(d,n=7){
  const start=addDays(d,1-n), map=new Map(), byId=new Map(), byPair=new Map(), list=[];
  for(let i=state.logs.length-1;i>=0;i--){
    const l=state.logs[i];
    if (!l.wordId||!l.date||l.date>d)continue;
    byId.set(l.id,l);
    if(l.pair)byPair.set(l.pair,l);
    if(l.date<start || l.invalidated || l.practice)continue;
    const k=l.date+'|'+l.wordId+'|'+l.pass;
    if(!map.has(k))map.set(k,l);
  }
  for(const date of Object.keys(state.days).filter(x=>x>=start&&x<=d).sort()){
    const seen=new Set();
    for(const e of state.days[date].events){
      if (!wrTest(e)||seen.has(e.id))continue;
      seen.add(e.id);
      const prefix=date+'|'+e.id+'|';
      const a=e.firstDate?byId.get(e.uid):map.get(prefix+'英→中');
      const b=e.firstDate?byPair.get(e.uid):map.get(prefix+'中→英');
      const norm=s=>String(s||'').normalize('NFKC').toLowerCase().trim();
      list.push({...e,date,hint1:e.hint1??a?.usedHint??null,hint2:e.hint2??b?.usedHint??null,
        inputMismatch:e.spelling&&b?.inputValue?norm(b.inputValue)!==norm(b.word):false});
    }
  }
  return list;
}
function wrGroup(a,key){
  const m=new Map();
  for(const v of a){
    const k=key(v);
    if(!m.has(k))m.set(k,[]);
    m.get(k).push(v);
  }
  return m;
}
function wrRows(d,n){
  const start=addDays(d,1-n);
  const logs=new Map(),additions=new Map();
  for(const l of state.logs){
    const date=l.date||getLogDateStr(l);
    if(date<start||date>d)continue;
    if(!logs.has(date))logs.set(date,[]);
    logs.get(date).push(l);
  }
  for (const w of state.words) additions.set(w.createdAt,1+(additions.get(w.createdAt)||0));
  const rows=[];
  for(let date=d;date>=start;date=addDays(date,-1)){
    const a=state.days[date], l=logs.get(date)||[];
    if(!a&&!l.length)continue;
    rows.push({date,day:a,logs:l,events:a?.events||[],added:additions.get(date)||0});
  }
  return rows;
}
function wrStats(rows){
  const events=rows.flatMap(r=>r.events), valid=events.filter(wrValid), logs=rows.flatMap(r=>r.logs);
  const firstSeen=new Set(), carry=[];
  for(const {date,events} of rows)for(const e of events){
    const key=date+'|'+e.id;
    if (!firstSeen.has(key)&&wrValid(e)&&['instant','wait'].includes(e.before))carry.push(e);
    firstSeen.add(key);
  }
  const ops=logs.filter(l=>l.date&&l.wordId);
  const paired=new Set(ops.filter(l=>l.pair).map(l=>l.pair));
  return {
    logs,events,valid,carry,rounds:events.filter(e=>!e.partial).length,unique:uniq(events),wordDays:rows.reduce((s,r)=>s+uniq(r.events),0),
    invalid:events.filter(e=>e.invalidated||e.r==='Invalid'),
    practice:events.filter(e=>e.practice||e.invalidated&&!e.tasks?.length&&e.originalSettlement),
    extra:ops.filter(l=>l.pass==='英→中'&&!paired.has(l.id)&&!l.invalidated),
    entered:valid.filter(e=>e.delta===1),exited:valid.filter(e=>e.delta===-1),
    reentries:valid.filter(e=>e.flags?.includes('重入')),
    seconds:rows.reduce((s,r)=>s+wrUsed(r.day),0)
  };
}

function wrTransfer(events,k){
  let incoming=0,outgoing=0,advanced=0,exit=0;
  for(const e of events){
    // Historical approved invalidations can retain an already-advanced base task.
    const normal=e.tasks?.find(x=>['due','longterm','catchup'].includes(x));
    if(normal===k&&e.next) {
      advanced++;
      if(e.next!==k)outgoing++;
    } else if(normal&&e.next===k)incoming++;
    if(!wrValid(e))continue;
    if(e.to===k&&e.from!==k)incoming++;
    if(e.from===k&&e.to!==k){outgoing++;if(!e.to)exit++;}
  }
  return {incoming,outgoing,advanced,exit};
}
function wrStage(e){return ({instant:'即时',wait:'间隔',chain:'连续',final:'终验',hard:'普通',verify:'历史复核'})[e.before]||'其他'}
function wrMode(k){return ({wrong:'错词本',batch:'自选批次',add:'录入',weak:'薄弱入口'})[k]||titles[k]||'其他'}
function wrPeriodSummary(es){
  const a=wrSummary(es), n=es.length;
  return '首独立 '+n+'；Easy/Good/Hard/Again '+[a.Easy,a.Good,a.Hard,a.Again].join('/')+
    '；双向无提示 Good：全部 '+wrRate(a.noHintGood,n)+'，无提示组 '+wrRate(a.noHintGood,a.noHint)+
    '；无提示成功（含 Easy） '+wrRate(a.noHintOk,a.noHint)+(a.unknown?'；提示未知 '+a.unknown:'');
}
function ratingLine(a){
  const rated=a.filter(l=>!l.invalidated&&!l.practice&&['Easy','Good','Hard','Again'].includes(l.rating));
  const any=rated.filter(l=>typeof l.usedHint==='boolean'), no=any.filter(l=>!l.usedHint);
  return ['Easy','Good','Hard','Again'].map(r=>r+' '+wrRate(rated.filter(l=>l.rating===r).length,rated.length)).join(' · ')+
    '；提示 '+wrRate(any.length-no.length,any.length)+'；无提示成功 '+wrRate(no.filter(l=>['Good','Easy'].includes(l.rating)).length,no.length);
}
function suggest(d){
  const observed=Object.entries(state.days).filter(([x,a])=>x<d&&x>=addDays(d,-7)&&a.events?.length).map(([,a])=>a);
  const es=observed.flatMap(a=>a.events).filter(wrValid);
  if(observed.length<7||es.length<70)return '前 7 天观测不足（需每天有结算且合计 ≥70 有效轮），维持当前设置。';
  const net=es.reduce((n,e)=>n+(e.delta||0),0);
  const finals=es.filter(e=>wrStageDone(e,'final'));
  const over=observed.filter(a=>wrUsed(a)>(a.budget?.minutes??a.prediction?.minutes??state.settings.minutes)*60).length;
  const risk=es.some(e=>e.flags?.includes('重入'))||net>=0;
  const advice=over?'先分段完成必要任务；未释放的名额不用削减。':risk?'优先看反复遗忘和近期 Hard，先不扩容。':!finals.length?'暂无终验样本，先继续观察。':'若连续有余时，可试将一个历史池上限加 1，观察一周。';
  return '此前七日薄弱净变化 '+net+'，Again 终验成功 '+wrRate(finals.filter(wrOk).length,finals.length)+'，超时 '+over+' 天。'+advice+'不会自动调参。';
}
function reportLink(p=plan()){
  const box=document.getElementById('dailyReport');
  if(!box)return;
  const d=todayStr(), day=dayData(d),s=state.settings, b=p.budget;
  const events=day.events;
  day.after=inventory(d,Date.now()); day.size=state.words.length;
  const pending=Object.values(p).flat().length;
  const ops=b?.ops??state.logs.filter(l=>l.date===d).length;
  // Capture once at the beginning of a day, never infer past plans on import.
  if(b&&!ops&&!events.length&&!day.prediction&&!day.seconds){
    day.prediction={at:Date.now(),minutes:b.minutes,requiredSec:b.requiredSec,mandatory:b.mandatory,expectedRounds:b.expectedRounds,optional:b.optional};
  }
  const previous=box.querySelector('details');
  const open=previous?.open,span=+previous?.dataset.spanDays||7;
  const missed=state.wrongBook.filter(e=>e.active&&e.step==='chain'&&e.credit&&e.nextReviewDate<d).length;
  const count=events.filter(wrValid).length;
  const key=nextAction(p);
  const headline=progressLine(p)+' · 有效双向 '+count+' 轮';
  box.innerHTML='<strong>学习报告 · '+d+'</strong><p>'+escapeHtml(headline)+'<br>操作 '+ops+'/'+s.ops+' · 预算已用 '+(wrUsed(day)/60).toFixed(1)+'/'+(b?.minutes??s.minutes)+' 分钟'+(wrTimeParts(day).legacy?'（含旧估时）':'')+'</p>'+
    (missed?'<p>连续恢复中断 '+missed+' 词，任务保留，成功后从第 1 天重计。</p>':'')+
    (ops>=s.ops||wrUsed(day)>=60*(b?.minutes??s.minutes)||uniq(events)+pending>s.goal?'<p>达到预警或预计超目标；必要任务保留。</p>':'')+
    '<p class="small">'+escapeHtml(suggest(d))+'</p><details><summary>任务、评分与趋势</summary><div class="small" style="overflow-wrap:anywhere"></div></details>';
  const details=box.querySelector('details');
  if(key) {
    const go=document.createElement('button'); go.className='btn primary'; go.textContent=actionButtonLabel(key);
    go.onclick=()=>claim(key);
    details.before(go);
  }
  details.ontoggle=()=>{if(details.open)draw(details.querySelector('div'),d,p,span)};
  if(open)details.open=true;
}
// On the upgrade date day.seconds may contain both old estimates and new focus.
// Derive the split for display only. Do not redistribute or backfill old values.
function wrTimeParts(day){
  const focus=(day.focus||[]).reduce((s,t)=>s+(['answer','check'].includes(t.kind)?t.seconds:0),0);
  const rest=(day.seconds||0)-focus;
  const manual=day.stopwatchSeconds;
  return {focus,legacy:rest>0.001?rest:0,manual:Number.isInteger(manual)&&manual>0&&manual<=86400?manual:null};
}
let wrManualDraft=null;
async function wrRecordStopwatch(d){
  if(reviewSubmitting||appLocked||d!==todayStr())return showToast('请等待保存完成或刷新当日报告');
  const current=wrTimeParts(state.days[d]||{}).manual;
  const initial=wrManualDraft?.date===d?wrManualDraft.value:current??'';
  const value=prompt('今日手工秒表累计秒数（整秒，替换而非累加）。仅作对照，不影响预算或评分；输入 0 可清除。',String(initial));
  if(value==null)return;
  wrManualDraft={date:d,value};
  if(!/^\d+$/.test(value.trim())||+value>86400)return showToast('请输入 0–86400 的整数秒');
  const seconds=Number(value)||null;
  if(seconds===current){wrManualDraft=null;return;}
  if(seconds==null&&!confirm('清除今日秒表对照值？变更记录仍保留。')){wrManualDraft=null;return;}
  if(d!==todayStr())return showToast('日期已变化，请刷新，未保存秒表');
  const next=cloneValue(state);
  noteChange(next,'手工秒表（秒）',current,seconds,'个人对照，不参与预算或评分');
  if(seconds==null)delete next.days[d].stopwatchSeconds;
  else next.days[d].stopwatchSeconds=seconds;
  try{await saveState(next);}
  catch(e){return showToast('秒表未保存，请重试：'+e.message);}
  wrManualDraft=null;
  showToast(seconds==null?'今日秒表已清除':'今日秒表已记录');
  renderDashboard();
}
function wrClockReport(rows,line,header){
  const days=rows.map(r=>r.day).filter(Boolean);
  const spans=days.flatMap(a=>a.focus||[]), segments=days.flatMap(a=>a.segments||[]);
  const clean=spans.filter(t=>['answer','check'].includes(t.kind));
  const sum=a=>a.reduce((v,t)=>v+t.seconds,0);
  const group=(a,key)=>Array.from(wrGroup(a,key).values(),sum);
  const text=values=>{
    if(!values.length)return '—';
    const v=[...values].sort((a,b)=>a-b),q=f=>v[Math.ceil(v.length*f)-1].toFixed(1);
    return v.length+' 份，P50 / P90 '+q(.5)+' / '+q(.9)+' 秒，合计 '+v.reduce((s,t)=>s+t,0).toFixed(1)+' 秒';
  };
  header('分段与耗时');
  const times=days.map(wrTimeParts), recorded=times.filter(t=>t.manual!=null);
  const total=(a,k)=>a.reduce((s,t)=>s+t[k],0);
  line('旧版相邻操作估时 / 未分类 '+(total(times,'legacy')/60).toFixed(2)+' 分钟；新版专注 '+(spans.length?(sum(clean)/60).toFixed(2)+' 分钟':'未记录')+'。预算另计阻塞、缺测预留和离开修正；不可混用为效率。');
  line('手工秒表：'+(recorded.length?recorded.length+' 天合计 '+total(recorded,'manual')+' 秒':'未记录')+'。仅作对照，未填不按零计，不计入预算。');
  line('计时 V2 仅在可答题时计时；离页、锁屏或后台暂停。连续 3 分钟无操作会暂停；检测到暂停前的超时片段列为未知。外部讨论无法自动区分，请主动暂停并另记。音频等待不算专注，起播回调不代表实际听到首音。');
  if(typeof audioSummary==='function')line(audioSummary(days));
  if(!spans.length){line('本期未记录新版分类计时。');return;}
  const duration=k=>sum(spans.filter(t=>t.kind===k)).toFixed(1);
  line('作答（旧计时含录入）/ 核对 / 等待音频 / 空闲或未知：'+['answer','check','audio','unknown'].map(duration).join(' / ')+' 秒。');
  line('学习分段：'+text(segments.map(x=>x.seconds)));
  const card=clean.filter(t=>t.id);
  line('每词总专注：'+text(group(card,t=>t.id)));
  const direction=t=>t.session+'|'+t.id+'|'+t.pass+'|'+t.before;
  for(const [k,a] of wrGroup(clean,t=>t.pass))line(k+'：'+text(group(a,direction)));
  for(const [k,a] of wrGroup(card,t=>wrMode(t.mode)))line(k+' · 方向段：'+text(group(a,direction)));
  for(const [k,a] of wrGroup(card.filter(t=>['instant','wait'].includes(t.before)),wrStage))line(k+'复测 · 方向段：'+text(group(a,direction)));
  line('方向段按同一会话、词、阶段、方向汇总；分段可能将同一轮拆开。');
  for(const s of segments.slice(-5))line(new Date(s.start).toLocaleString('zh-CN')+' → '+new Date(s.end).toLocaleTimeString('zh-CN')+'，专注 '+s.seconds.toFixed(1)+' 秒，'+s.closed);
}
function wrAge(d){
  const rows=Object.fromEntries(lanes.map(k=>[k,[0,0,0,0,0]]));
  function count(k,date,unknown){
    if(unknown){rows[k][4]++;return;}
    if(date>=d)return;
    const a=dateDiffDays(date,d);
    rows[k][a<=7?0:a<=30?1:a<=90?2:3]++;
  }
  for(const w of state.words){const [k,date]=normalTask(w,d);count(k,date,w.unscheduled);}
  for(const e of state.wrongBook)if(lane(e))count(lane(e),e.nextReviewDate,false);
  return rows;
}
function wrDailyQueues(p,d,line,header){
  const a=dayData(d), es=a.events, aged=wrAge(d), active=Object.values(p).flat();
  header('今天的队列');
  line('计划按本日已推进和当前已释放合计，非一次性配额。逾期分龄 1–7 / 8–30 / 31–90 / >90 天；原日期不明另列。');
  const entries=new Map(state.wrongBook.map(e=>[e.wordId,e]));
  const left=Object.fromEntries(lanes.map(k=>[k,0])),now=Date.now();
  for(const w of active){
    const e=entries.get(w.id),[k,date]=normalTask(w,d);
    if(lane(e)&&ready(e,d,now))left[lane(e)]++;
    if(date<=d&&!['wait','instant'].includes(e?.step))left[k]++;
  }
  for(const k of lanes){
    const b=a.after[k],done=es.filter(x=>x.tasks?.includes(k)).length;
    line(titles[k]+' '+(a.before?.[k]?.total??'—')+' → '+b.total+'；到期/逾期/未来 '+[b.due,b.late,b.future].join('/')+
      '；计划/完成/余 '+[done+left[k],done,left[k]].join('/')+'；逾期分龄 '+aged[k].slice(0,4).join('/')+(aged[k][4]?'，原日期未知 '+aged[k][4]:''));
  }
  const t=addDays(d,1), levels=new Map();
  for(const e of state.wrongBook.filter(e=>e.source==='recent'&&e.active)){
    const k=wrStage({before:e.step})+':'+e.credit;
    levels.set(k,(levels.get(k)||0)+1);
  }
  line('恢复分布（阶段:成功数） '+[...levels].map(([k,v])=>k+' ×'+v).join('，'));
  line('明日新到期（不含顺延和未来录入）：正常 '+state.words.filter(w=>{const [k,date]=normalTask(w,t);return date===t&&k==='due'}).length+'，恢复与历史 '+state.wrongBook.filter(e=>e.active&&e.nextReviewDate===t).length);
}
function wrPressureGraph(rows,out,line,header){
  const known=rows.filter(x=>x.day?.after?.catchup&&x.day.after.longterm);
  if(!known.length)return;
  header('长期 + 补习 · 库存和到期');
  line('灰条为总库存，蓝条为已到期（含逾期）。二者与薄弱词可能重合，不能再相加。');
  const samples=known.slice().reverse().filter((r,i,a)=>i===a.length-1||i%Math.ceil(a.length/10)===0);
  const peak=Math.max(1,...known.map(r=>r.day.after.longterm.total+r.day.after.catchup.total));
  for(const {date,day} of samples){
    const {longterm:l,catchup:c}=day.after;
    const total=l.total+c.total, due=l.due+l.late+c.due+c.late;
    out.push('<p>'+escapeHtml(date)+' · 库存 '+Number(total)+'，已到期 '+Number(due)+'</p>'+
      '<div style="height:8px;background:#dce4ee;width:'+100*total/peak+'%"><div style="height:8px;background:#245fc8;width:'+100*due/Math.max(1,total)+'%"></div></div>');
  }
}

function wrTrend(rows,line,header){
  header('每日快照 · 最新在前');
  for(let i=0;i<rows.length;i++){
    const {date,day,logs,events,added}=rows[i], b=day?.after, old=rows[i+1];
    if(!b){line(date+' · '+logs.length+' 操作，约 '+new Set(logs.map(l=>l.wordId||l.word)).size+' 个词（旧日志按词面），队列、耗时 —');continue;}
    const w=b.weak.total+b.again.total, v=events.filter(wrValid);
    const ins=v.filter(e=>e.delta===1), ex=v.filter(e=>e.delta===-1), f=wrTransfer(events,'longterm');
    const plan=day.prediction, budget=day.budget?.minutes??plan?.minutes;
    const hard=v.filter(e=>e.before&&['Hard','Again'].includes(e.r)).length;
    const reset=v.filter(e=>e.flags?.some(f=>f.includes('重置'))).length;
    const time=wrTimeParts(day);
    let desc=date+' · 新增 '+added+'，'+uniq(events)+' 词，'+events.filter(e=>!e.partial).length+' 轮，'+logs.length+' 操作，预算计时 '+(wrUsed(day)/60).toFixed(1)+' 分钟'+
      (time.legacy?'（含旧估时 / 未分类 '+(time.legacy/60).toFixed(1)+' 分）':'')+(time.manual!=null?'，手工秒表 '+time.manual+' 秒':'')+
      (budget&&wrUsed(day)>60*budget?'（超时）':'')+'。薄弱 '+w+'/'+day.size+' ('+percent(w,day.size)+')；入/出 '+ins.length+'/'+ex.length+
      '，去重入/出 '+uniq(ins)+'/'+uniq(ex)+'，净 '+(ins.length-ex.length)+'；恢复失败/重置 '+hard+'/'+reset+
      '，即时/间隔 '+['instant','wait'].map(k=>v.filter(e=>e.before===k).length).join('/')+'，合并 '+events.filter(e=>e.tasks?.length>1).length+'。';
    const previous=old?.date===addDays(date,-1)?old.day?.after?.longterm:null;
    const initially=day.before?.longterm;
    const newDue=previous&&initially?initially.due+initially.late-previous.due-previous.late:null;
    desc+='历史 '+b.backlog.total+'；长期逾期 '+b.longterm.late+'，日初到期净变化 '+(newDue??'—')+'，已推进 '+f.advanced+'，转入/出 '+f.incoming+'/'+f.outgoing+'。';
    if(plan){
      const error=wrUsed(day)-plan.requiredSec;
      desc+='日初必要 '+plan.mandatory+' 词，预测 '+(plan.requiredSec/60).toFixed(1)+' 分钟；全天耗时差 '+(error/60).toFixed(1)+' 分钟（含可选或未做，非同量误差）。';
    }
    line(desc);
    const source=logs.filter(x=>x.date&&x.wordId);
    if (source.length)line('操作分布 · '+ratingLine(source));
    for(const c of day.changes||[]){
      const printable=x=>typeof x==='object'?JSON.stringify(x):String(x??'—');
      line('变动 '+date+' · '+(c.key||c.kind||'设置')+' '+printable(c.from)+' → '+printable(c.to)+' · '+(c.reason||'未注明'));
    }
  }
}
function draw(box,d,p,n){
  const out=[], line=x=>out.push('<p>'+escapeHtml(String(x))+'</p>'), header=x=>out.push('<p><strong>'+escapeHtml(String(x))+'</strong></p>');
  const rows=wrRows(d,n), dates=rows.filter(r=>r.day), first=wrFirst(d,n), s=wrStats(dates);
  const days=dates.length, measured=dates.filter(r=>r.events.length), seen=measured.length;
  const host=box.closest?.('details');
  if(host)host.dataset.spanDays=String(n);
  out.push('<div>'+[1,7,14,30,60,90,180].map(i=>'<button class="btn small-btn '+(i===n?'primary':'')+'" data-span="'+i+'">'+i+'日</button>').join(' ')+'</div>');
  header('截至 '+d+' · '+n+' 日');
  line('有状态记录 '+days+' 天，其中有轮次 '+seen+' 天。新机制指标不补造旧日志；— 表示缺失。');
  if(days) {
    const v=s.valid, invalid=s.invalid;
    line('新增 '+rows.reduce((a,x)=>a+x.added,0)+'（按现存录入日期）；'+s.wordDays+' 词日，跨日去重 '+s.unique+' 词，'+s.rounds+' 轮，'+s.logs.length+' 操作，预算计时 '+(s.seconds/60).toFixed(2)+' 分钟（旧估时与新版专注见分段）。');
    if(s.events.length!==s.rounds)line('无效半轮 '+(s.events.length-s.rounds)+' 次不计完整双向。');
    line('有效结算 '+v.length+'；无效标记 '+invalid.length+'（含相关练习 '+s.practice.filter(e=>e.invalidated).length+'）；练习 '+s.practice.length+'。即时/间隔 '+['instant','wait'].map(k=>v.filter(e=>e.before===k).length).join('/')+'，其中当日首轮即补救 '+s.carry.length+'。');
    line('本期英中日志尚无反向配对 '+s.extra.length+'（含未完成或跨日）；合并 '+s.events.filter(e=>e.tasks?.length>1).length+' 轮。无效与练习只计工作量，不计通过。');
    const limits=dates.filter(x=>x.day.prediction&&x.events.length&&x.date<d);
    line('有历史预算的已结束学习日达标率 '+wrRate(limits.filter(x=>wrUsed(x.day)<=60*(x.day.budget?.minutes??x.day.prediction.minutes)).length,limits.length)+'。原版无预算快照的日期不推算。');
    header('首次有效独立评估');
    line('按结算日、词 ID 取首次，排除补救、间隔、无效、练习和手选批次。早期提示以当日首遍方向日志为准。');
    line(wrPeriodSummary(first));
    for(const [mode,es] of wrGroup(first,e=>e.mode))line(wrMode(mode)+' · '+wrPeriodSummary(es));
    const info=wrSummary(first);
    line('首次拼写标志 '+info.spelling+'，其中实际输入不符 '+info.mismatch+'（代理值）；主动放弃 '+first.filter(e=>e.giveUp).length+'；两方向均困难 '+first.filter(e=>['Hard','Again'].includes(e.a)&&['Hard','Again'].includes(e.b)).length+'。');
    line('初次拼写标志/主动放弃伴随进入 '+first.filter(e=>e.spelling&&e.delta===1).length+'/'+first.filter(e=>e.giveUp&&e.delta===1).length+'（可重合）。');
    for(const [reason,a] of wrGroup(s.logs.filter(l=>l.reason),x=>x.reason))line('自报：'+reason+' '+a.length+' 次');
    for(const [reason,a] of wrGroup(invalid,x=>x.invalidReason||'未注明'))line('无效：'+reason+' '+a.length+' 轮');
    header('恢复与进出');
    const entered=s.entered.length, exited=s.exited.length, growth=entered-exited;
    line('进入 '+entered+'（'+uniq(s.entered)+' 词）／退出 '+exited+'（'+uniq(s.exited)+' 词）／净 '+growth+'；重入 '+s.reentries.length+' 次、'+uniq(s.reentries)+' 词。普通转专项不计新进入。');
    if(seen)line('每学习日入/出 '+(entered/seen).toFixed(2)+' / '+(exited/seen).toFixed(2)+'；重入占进入 '+wrRate(s.reentries.length,entered)+'。');
    const recovery=v.filter(e=>e.tasks?.some(t=>['weak','again'].includes(t)));
    line('到期恢复成功 '+wrRate(recovery.filter(wrOk).length,recovery.length)+'；失败 '+wrRate(recovery.filter(e=>!wrOk(e)).length,recovery.length)+'。');
    for(const k of ['hard','instant','wait','chain','final','verify']){
      const a=v.filter(e=>wrStageDone(e,k));
      line(wrStage({before:k})+' 通过 '+wrRate(a.filter(wrOk).length,a.length)+'；Hard / Again '+['Hard','Again'].map(r=>a.filter(e=>e.r===r).length).join('/'));
    }
    const flags=wrGroup(v.flatMap(e=>e.flags||[]),x=>x);
    line([...flags].map(([k,a])=>k+' '+a.length).join(' · ')||'未观测到阶段事件');
    for(const k of lanes){
      const f=wrTransfer(s.events,k);
      line(titles[k]+' · 转入 '+f.incoming+'，转出（含退出） '+f.outgoing+'，事件净 '+(f.incoming-f.outgoing)+'，成功离队 '+f.exit);
    }
    const manual=dates.flatMap(x=>x.day.changes||[]).filter(c=>Number.isFinite(c.delta));
    line('人工调整单列 '+manual.length+' 项（薄弱净变化 '+manual.reduce((a,c)=>a+c.delta,0)+'）；历史未记录的变化不可推断。');
    if(days===n&&dates.at(-1).day.before&&dates[0].day.after){
      const score=b=>b.weak.total+b.again.total;
      const start=score(dates.at(-1).day.before), end=score(dates[0].day.after);
      line('薄弱库存 '+start+' → '+end+'，库存差扣除结算净变化 '+(end-start-growth)+'；如非零请核对导入、删除及手动修复。');
    }
    const transition=from=>s.events.filter(e=>e.tasks?.includes(from)&&e.next==='longterm').length;
    line('核心转长期 '+transition('due')+'，补习转长期 '+transition('catchup')+'。正常计划与错词可重叠。');
  }
  wrDailyQueues(p,d,line,header);
  wrClockReport(dates,line,header);
  trialReport(dates,first,p,line,header);
  if(d===todayStr())out.push('<button type="button" class="btn small-btn" data-stopwatch>记录今日手工秒表（可选）</button>');
  wrPressureGraph(rows,out,line,header);
  header('操作日志分布（含补救）');
  line('各组按方向操作计，提示以有标志者为分母，无提示成功含 Easy。原始方向分可能含旧版重复和已修复测试，不作为有效独立评估。');
  for(const [k,l] of wrGroup(rows.flatMap(r=>r.logs),l=>(l.source||'未知')+' '+(l.pass||'未知')))line(k+' / '+l.length+' 操作：'+ratingLine(l));
  wrTrend(rows,line,header);
  header('数据核查');
  for(const row of state.importAudit||[])line('手动导入 · '+new Date(row.at).toLocaleString('zh-CN')+' · 词数 '+row.from+' → '+row.to+'，薄弱变化 '+row.delta+'（非学习流量）')
  const h=state.repair;
  if(h)line('旧版迁移时历史计数（不是当前错误）：词/错词/日志 '+[h.words,h.records,h.logs].join('/')+'；日期异常 '+h.badDates+'，遗漏 '+h.missing+'，阶段映射 '+h.stages+'，补习池 '+h.queued+'。');
  line('当前待补习 '+state.words.filter(w=>w.catchupPending).length+'，其中原排程未知 '+state.words.filter(w=>w.catchupPending&&w.unscheduled).length+'；当前无合法调度日期 '+state.words.filter(w=>!validDay(normalTask(w,d)[1])).length+'。更多诊断见设置。');
  box.innerHTML=out.join('');
  box.querySelectorAll('[data-stopwatch]').forEach(b=>b.onclick=()=>wrRecordStopwatch(d));
  box.querySelectorAll('[data-span]').forEach(b=>b.onclick=()=>draw(box,d,p,+b.dataset.span));
  if(/^before-schema[89]-[a-f0-9]+$/.test(state.originalKey)){
    const b=document.createElement('button'); b.className='btn'; b.textContent='下载迁移前原始数据';
    b.onclick=async()=>{
      try {
        const raw=await dbGetFrom(STORE_META,state.originalKey);
        if(!raw || !state.originalKey.endsWith('-'+checksumState(raw)))throw Error('原始备份不存在或校验不一致');
        downloadJSONFile(raw,'before-schema'+state.schema+'.json');
      }catch(e){showToast('请使用迁移前原设备备份：'+e.message);}
    };
    box.append(b);
  }
}

// Clock V2: wall time labels the local day; elapsed time comes from performance.now.
function tCard(){
  const c=wrCurrentCard()
  if(!c||!c.id)return null
  const s=document.querySelector('#wrongbook.active')?wrongBookSession:reviewSession
  if(!s)return null
  const instance=cardIdentity(s,c.id)
  return {...c,instance,kind:s.showAnswer?'check':'answer'}
}
function tDay(d){
  return dayData(d).time2??={block:0,reserve:0,away:0,interruptions:[],saves:[]}
}
const timer2={card:null,hold:'',mono:null,wall:null,last:0,sounds:new Set(),saving:false}
function tFlush(wall=Date.now(),mono=performance.now()){
  const t=timer2
  if(t.mono==null||!t.card)return
  const ms=mono-t.mono,drift=Math.abs(wall-t.wall-ms)>2000||ms<0
  const live=Math.max(0,Math.min(ms,t.last+180000-t.mono))
  if(drift)t.card.gap=true
  const end=t.wall+live,blocking=t.sounds.size>0
  if(live>0){
    const {paid,gap,...meta}=t.card
    const ctx={...meta,kind:blocking?'audio':t.card.kind}
    wrInterval(t.wall,end,ctx,t.card.instance)
    if(blocking)tBlock(t.wall,end,'audio',t.card.instance)
    t.card.paid+=live/1000
  }
  t.wall=wall;t.mono=mono
  if(mono-t.last>=180000||drift){
    const j=tDay(formatDate(new Date(end)))
    j.interruptions.push({id:uuid(),instance:t.card.instance,at:end,unknown:drift?null:(ms-live)/1000,
      reason:drift?'时钟改变':'180 秒无交互',counted:(state.days[formatDate(new Date(end))].focus||[]).filter(x=>x.instance===t.card.instance&&x.kind!=='audio').reduce((sum,x)=>sum+Math.max(0,Math.min(x.end,end)-Math.max(x.at,end-180000))/1000,0)})
    if(!drift)t.idle={key:j.interruptions.at(-1).id,date:formatDate(new Date(end)),mono,wall}
    t.card.gap=true;t.hold=drift?'时钟改变':'空闲暂停';t.mono=null
    wrCheckpoint()
  }
}
// Save is known only after the foreground transaction. Debit its union with
// recorded audio once, reducing only this instance's original reservation.
function tBlock(start,end,type,id){
  let seconds=0
  while(end>start){
    const dt=new Date(start),date=formatDate(dt),j=tDay(date)
    dt.setHours(24,0,0,0)
    const stop=Math.min(+dt,end)
    let ms=stop-start
    if(type==='save'){
      const ranges=[...(state.days[date].focus||[]).filter(x=>x.kind==='audio'&&x.instance===id).map(x=>[x.at,x.end]),
        ...j.saves.filter(x=>x.instance===id).map(x=>[x.start,x.end])]
      let cursor=start
      for(const [a,b] of ranges.sort((x,y)=>x[0]-y[0])){
        const from=Math.max(a,cursor),to=Math.min(b,stop)
        if(from<to){ms-=to-from;cursor=to}
      }
      j.saves.push({instance:id,start,end:stop,counted:ms/1000})
    }
    j.block+=ms/1000
    seconds+=ms/1000
    start=stop
  }
  if(type!=='save'||!seconds)return
  const t=timer2
  if(t.card?.instance===id)t.card.paid+=seconds
  const pending=t.pending
  if(pending?.instance!==id)return
  // The committed state is a clone, not the pre-write log object.
  const log=pending.log.id?state.logs.find(x=>x.id===pending.log.id):pending.log
  const evidence=log?.timing
  if(evidence?.instance!==id)return
  const credit=Math.min(evidence.reserve,seconds)
  evidence.paid+=seconds
  evidence.saveSeconds=(evidence.saveSeconds||0)+seconds
  evidence.reserve-=credit
  if(credit){
    const j=tDay(pending.date)
    j.reserve=Math.max(0,j.reserve-credit)
  }
}
function tCloseIdle(){
  const t=timer2,a=t.idle
  if(!a)return
  t.idle=null
  const r=state.days[a.date]?.time2?.interruptions.find(x=>x.id===a.key)
  if(!r||r.decision)return
  const elapsed=performance.now()-a.mono
  if(elapsed>=0&&Math.abs(Date.now()-a.wall-elapsed)<2000&&todayStr()===a.date)r.unknown+=elapsed/1000
  else r.uncertainEnd=true
}
function tStop(reason,hold=false){
  const t=timer2
  tFlush();tCloseIdle()
  if(t.card){
    const a=dayData().segments?.at(-1)
    if(reason==='已结束')(state.clockStops??={})[t.card.instance]=true
    if(a?.session===t.card.instance)a.closed=t.hold==='已结束'?'已结束':reason
    if(hold||reason==='离开页面')t.card.gap=true
    wrCheckpoint()
  }
  if((hold||reason==='离开页面')&&t.hold!=='已结束')t.hold=reason
  t.sounds.clear();t.mono=null
}
function tView(action=''){
  const t=timer2
  if(t.saving||appLocked)return
  tFlush()
  const c=tCard()
  if(!c){if(t.mono!=null)tStop('离开页面');return tPaint()}
  if(t.card?.instance!==c.instance){
    t.sounds.clear()
    const previous=Object.values(state.days).flatMap(j=>j.focus||[]).filter(v=>v.instance===c.instance)
    const saves=Object.values(state.days).flatMap(j=>j.time2?.saves||[]).filter(v=>v.instance===c.instance)
    const last=Object.keys(state.days).sort().reverse().map(d=>state.days[d].segments?.findLast(a=>a.session===c.instance)).find(Boolean)
    const ended=state.clockStops?.[c.instance]??(last?.closed==='已结束')
    if(ended)t.hold='已结束'
    else if(t.hold==='已结束')t.hold=''
    t.card={...c,gap:!!previous.length||!!saves.length||ended,
      paid:previous.reduce((s,x)=>s+x.seconds,0)+saves.reduce((s,x)=>s+(x.counted??(x.end-x.start)/1000),0)}
    t.last=performance.now();t.mono=null
  }
  t.card.kind=c.kind
  if(action==='start'||action==='active'&&t.hold!=='已结束'){
    tCloseIdle()
    if(t.hold)t.card.gap=true
    if(action==='start'&&t.hold==='已结束'){
      ;(state.clockStops??={})[c.instance]=false
      wrCheckpoint()
    }
    t.hold='';t.last=performance.now()
  }
  if(!t.hold&&t.mono==null){t.wall=Date.now();t.mono=t.last=performance.now()}
  tPaint()
}
function tPaint(){
  const host=document.querySelector('#review.active,#wrongbook.active,#add.active')
  if(!host)return
  let box=host.querySelector('.wr-clock')
  if(!box){box=document.createElement('div');box.className='wr-clock';host.prepend(box)}
  const t=timer2,on=t.mono!=null
  const token=[on,t.hold,(wrUsed(state.days[todayStr()])/60).toFixed(1),t.card?.instance].join('|')
  if(box.dataset.paint===token)return
  box.dataset.paint=token
  box.innerHTML='<span>'+(on?'计时中':t.hold||'未进入答题')+' · 预算 '+(wrUsed(state.days[todayStr()])/60).toFixed(1)+' 分 </span>'+
    '<button class="btn small-btn" data-action="timer">'+(on?'暂停':'开始 / 继续')+'</button><button class="btn small-btn" data-action="end">结束</button>'
  box.onclick=e=>{
    if(!e.target.dataset.action)return
    if(e.target.dataset.action==='end')tStop('已结束',true)
    else if(on)tStop('已暂停',true)
    else tView('start')
    tPaint()
    if(!on||e.target.dataset.action==='end')flushCheckpoint()
  }
  tCorrections(box)
}
function tCorrections(host){
  for(const [date,j] of Object.entries(state.days)){
    const rec=j.time2?.interruptions?.find(r=>!r.decision&&r.unknown!=null)
    if(!rec)continue
    const b=document.createElement('button');b.className='btn small-btn'
    b.textContent=date+' 空闲核对（可稍后）'
    b.onclick=async()=>{
      tCloseIdle()
      const raw=prompt('输入已经计入的离开秒数（0–'+Math.floor(rec.counted)+'），持续学习填“学习”，取消稍后处理。未知段不自动计费。')
      if(!raw)return
      if(raw!=='学习'&&(!/^\d+$/.test(raw)||+raw>rec.counted))return showToast('超出本段已计时长')
      const next=cloneValue(state),t=next.days[date].time2,r=t.interruptions.find(x=>x.id===rec.id)
      if(!r||r.decision)return
      const before=wrUsed(next.days[date])
      const remains=Math.max(0,(next.days[date].seconds||0)-t.away)
      if(raw!=='学习'&&+raw>remains)return showToast('不能超过当日已计学习时长')
      if(raw==='学习')t.confirmed=(t.confirmed||0)+r.unknown
      else {
        t.away+=+raw
        if(timer2.card?.instance===r.instance)r.correctPaid=+raw
      }
      Object.assign(r,{decision:raw,confirmedAt:Date.now(),before,after:wrUsed(next.days[date])})
      try{await saveState(next);if(r.correctPaid&&timer2.card?.instance===r.instance)timer2.card.paid=Math.max(0,timer2.card.paid-r.correctPaid);host.dataset.paint='';renderDashboard();tPaint()}catch(e){showToast(e.message)}
    }
    host.append(b);break
  }
}
function tAudio(detail){
  const t=timer2
  if(t.saving||document.hidden||t.mono==null)return
  if(detail.phase==='start'){
    if(!detail.wordId||detail.wordId!==t.card?.id||tCard()?.instance!==t.card.instance)return
    tFlush();t.sounds.add(detail.id)
  }else if(t.sounds.has(detail.id)){tFlush();t.sounds.delete(detail.id)}
}
function tBeginSave(){
  const t=timer2
  tFlush()
  t.mono=null;t.saving=true;t.sounds.clear()
  t.pending=null
  t.save={start:Date.now(),mono:performance.now(),id:t.card?.instance}
}
function tEndSave(committed=true){
  const t=timer2,a=t.save
  if(!committed)t.pending=null
  if(a?.id){
    tBlock(a.start,a.start+Math.max(0,(a.until??performance.now())-a.mono),'save',a.id)
    if(committed&&state.clockStops)delete state.clockStops[a.id]
    wrCheckpoint()
  }
  t.pending=null;t.save=null;t.saving=false
}
function tEvidence(log,kind,instance){
  const d=todayStr(),c=timer2.card
  const match=c?.instance===instance,paid=match?c.paid:0
  const reliable=!!(match&&paid>0&&!c.gap&&!timer2.hold)
  let reserve=0,source='完整',median=null
  if(!reliable){
    const firstDate=addDays(d,-13)
    const prior=state.logs.filter(l=>l.date>=firstDate&&l.date<=d&&l.pass===log.pass&&l.timing?.reliable)
    const same=prior.filter(l=>l.timing.kind===kind)
    const sample=same.length>=8?same:prior.length>=12?prior:[]
    source=sample.length?(sample===same?'同类同向 P75':'同向 P75'):'先验 53.4 秒/轮平分'
    const values=sample.map(l=>l.timing.paid)
    if(values.length)median=wrpQuantile(values,.5)
    reserve=Math.max(0,(values.length?wrpQuantile(values,.75):26.7)-paid)
    tDay(d).reserve+=reserve
  }
  log.timing={instance,kind,paid,reliable,source,median,reserve}
  timer2.pending={instance,date:d,log}
}
if(typeof window.setInterval==='function'){
  document.addEventListener('click',e=>{
    if(!trialOn('timer')||activeWriter||!e.target.closest('#review.active,#wrongbook.active'))return
    if(e.target.closest('.wr-clock,[data-cover-control]'))return
    if(e.target.closest('#hintBtn,#showAnswerBtn,#giveUpBtn,#skipBtn,#reviewSpeakBtn,#wrongbookHintBtn,#wrongbookShowAnswerBtn,#wrongbookGiveUpBtn,#wrongbookSpeakBtn,#wrongbookAnswerSpeakBtn,#ratingWrap button,#wrongbookActions button,.wr-tools button,.sensePanel input,.sensePanel select'))tView('active')
  },true)
  document.addEventListener('input',e=>{
    if(trialOn('timer')&&['reviewInputEnglish','wrongbookInputEnglish'].includes(e.target.id))tView('active')
  },true)
  window.setInterval(()=>{
    if(!trialOn('timer')||timer2.mono==null||document.hidden||activeWriter)return
    tFlush();tPaint()
    if(performance.now()-(timer2.lastDraft||0)>30000){timer2.lastDraft=performance.now();wrCheckpoint()}
  },1000)
}

function trialReport(rows,first,p,line,header){
  header('预算与试行证据')
  const entries=rows.flatMap(x=>x.events).filter(wrValid)
  const sum=fn=>rows.reduce((n,x)=>n+(fn(x.day)||0),0).toFixed(1)
  const clocks=rows.some(x=>x.day.time2)
  line('原始用时 '+sum(x=>x.seconds)+' 秒，确认持续学习 +'+sum(x=>x.time2?.confirmed)+' 秒；'+(clocks?'前台阻塞 '+sum(x=>x.time2?.block)+'，离开扣减 '+sum(x=>x.time2?.away)+'，缺测预留 '+sum(x=>x.time2?.reserve)+' 秒（仅 V2）':'等待、修正和缺测预留未知'))
  const logs=rows.flatMap(x=>x.logs)
  line('有效双向 '+entries.length+'，首测 '+first.length+'，其余有效复测 '+(entries.length-first.length)+'；可靠计时方向 '+wrRate(logs.filter(l=>l.timing?.reliable).length,logs.length))
  const b=p?.budget
  if(b?.late)for(const k of ['backlog','longterm']){
    const a=entries.filter(e=>e.tasks?.some(t=>group(t)===k)),own=a.filter(e=>e.slot===k&&!e.recheck)
    const late=k==='backlog'?Math.max(b.late.backlog,b.late.verify):Math.max(b.late.longterm,b.late.catchup)
    const known=a.filter(e=>e.arrivals?.[k])
    line(titles[k]+'：独立 '+own.length+'，合并 '+a.filter(e=>e.slot!==k&&e.tasks.length>1).length+
      '；结算中新到期/再次到期 '+(known.length?known.filter(e=>e.arrivals[k]==='first').length+'/'+known.filter(e=>e.arrivals[k]==='return').length:'未知')+
      '，未分类 '+(a.length-known.length)+'；当前最久逾期 '+(Number.isFinite(late)?late+' 天':'未知')+'；'+(p[k].length?'已释放':b.deferrals?.[k]||b.reason||'暂无释放'))
  }
  for(const level of ['A','B']){
    let total=0,seen=0,hit=0
    for(const {senses:a} of first)for(const g of a?.groups||[])if(g.level===level){
      total++;const v=a.marks[g.id];if(v&&v!=='U')seen++;if(v==='I')hit++
    }
    line(level+' 组独立/已评 '+(seen?wrRate(hit,seen):'未知')+'，已评/总组 '+(total?wrRate(seen,total):'未知'))
  }
  const recommended=first.map(e=>e.senses).filter(a=>a?.suggested)
  line('建议与确认一致 '+wrRate(recommended.filter(a=>a.suggested===a.confirmed).length,recommended.length)+'；宽松改判 '+recommended.filter(a=>a.override).length+'（理由见方向日志）')
}
