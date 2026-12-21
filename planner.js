// Word Recall 6.3: a soft time budget constrains *new* optional batches only.
// Planning does not write dates, advance stages, count attempts or change settings.
function wrpQuantile(values,q) {
  if(!values.length)return null
  const a=[...values].sort((x,y)=>x-y),i=(a.length-1)*q,j=Math.floor(i)
  return a[j]+(a[Math.ceil(i)]-a[j])*(i-j)
}
// Shared with stats.js. An independent recall sample is not the same thing
// as a valid settlement: a chosen batch can settle a due task, but is not a test.
function wrOk(e){return e.r==='Good'||e.r==='Easy'}
function wrValid(e){return !e.invalidated&&!e.practice&&['Good','Easy','Hard','Again'].includes(e.r)}
function wrTest(e){return wrValid(e)&&!['instant','wait'].includes(e.before)&&e.mode!=='batch'}
// Use on valid settlements. A scheduled stage is only counted when actually due.
function wrStageDone(e,stage){
  const task=['instant','wait','chain','final'].includes(stage)?'again':e.from
  return e.before===stage&&e.tasks?.includes(task)
}
// Principal cost class only: merged work takes one round, even with two outcomes.
function wrpKind(v){
  if(v.before==='instant'||v.before==='wait')return v.before
  if(v.tasks?.includes('due'))return 'due'
  if(v.tasks?.includes('again'))return v.before==='final'?'final':'chain'
  return group(v.from||v.tasks?.[0]||v.mode)
}
function wrpEstimate(d){
  const all=[],range=[],times={},pool=[]
  const start=addDays(d,-30),start14=addDays(d,-14),start7=addDays(d,-7)
  for(const date of Object.keys(state.days).filter(x=>x>=start&&x<d).sort()){
    const a=state.days[date],seen=new Set(),events=a.events||[]
    if(date>=start14&&events.length&&a.seconds>0)range.push(a.seconds/events.length)
    const focus=new Map()
    if(date>=start14)for(const t of a.focus||[]){
      if(!['answer','check'].includes(t.kind)||!(t.seconds>0)||!t.id||!['英→中','中→英'].includes(t.pass))continue
      if(!focus.has(t.id))focus.set(t.id,[])
      focus.get(t.id).push(t)
    }
    const last=new Map()
    for(const e of events){
      const from=last.get(e.id)||0
      last.set(e.id,e.at)
      if(!wrValid(e))continue
      const k=wrpKind(e)
      // Require paired evidence, without treating old unclassified seconds as new timing.
      const spans=focus.get(e.id)?.filter(t=>t.at>from&&t.at<=e.at)
      if(spans&&new Set(spans.map(x=>x.pass)).size===2){
        const cost=spans.reduce((v,t)=>v+t.seconds,0)
        ;(times[k]??=[]).push(cost)
        pool.push(cost)
      }
      const first=!seen.has(e.id)&&wrTest(e)
      if(first)seen.add(e.id)
      all.push({e,first,date,k})
    }
  }
  const flow={}
  for(const [n,cut] of [[7,start7],[14,start14],[30,start]]){
    const rows=all.filter(x=>x.date>=cut),f=rows.filter(x=>x.first)
    const dayCount=new Set(rows.map(x=>x.date)).size
    const count=fn=>rows.filter(x=>fn(x.e)).length
    const entered=count(e=>e.delta===1),exited=count(e=>e.delta===-1)
    flow[n]={dayCount,entered,exited,net:entered-exited,first:f.length,again:f.filter(x=>x.e.r==='Again').length,hard:f.filter(x=>x.e.r==='Hard').length,
      reentry:count(e=>e.flags?.includes('重入'))}
    for(const stage of ['chain','final']){
      const completed=rows.filter(x=>wrStageDone(x.e,stage))
      flow[n][stage]=completed.length
      flow[n][stage+'Pass']=completed.filter(x=>wrOk(x.e)).length
    }
  }
  const cost={},rate={},samples={}
  const generic=pool.length>=12?wrpQuantile(pool,.5):53.4
  const band=pool.length>=12?pool:range
  const low=Math.min(generic,wrpQuantile(band,.25)||generic*.8),high=Math.max(generic,wrpQuantile(band,.75)||generic*1.2)
  const first=all.filter(x=>x.first)
  // Exponential-style recency bands. Sparse classes shrink toward overall performance.
  const weight=x=>x.date>=start7?1:x.date>=start14?.5:.25
  const sum=rows=>rows.reduce((v,x)=>v+weight(x),0)
  const prob=first.length?sum(first.filter(x=>x.e.r==='Again'))/sum(first):.094
  for(const k of ['due','weak','chain','final','instant','wait','backlog','longterm']){
    const rows=first.filter(x=>x.k===k),n=sum(rows)
    samples[k]={first:rows.length,again:rows.filter(x=>x.e.r==='Again').length,timed:times[k]?.length||0}
    rate[k]=(sum(rows.filter(x=>x.e.r==='Again'))+20*prob)/(n+20)
    cost[k]=samples[k].timed>=8?wrpQuantile(times[k],.5):generic
  }
  return {flow,cost,rate,samples,prob,generic,low,high,timed:pool.length}
}
function wrpRecent(e,d){
  return e?.step==='hard'&&e.lastResult==='Hard'&&e.credit===0&&validDay(e.lastWeakDate)&&
    e.lastWeakDate>=addDays(d,-14)&&e.lastWeakDate<=d
}
function plan(d=todayStr(),now=Date.now()){
  const settings=state.settings,day=state.days[d]||{},events=day.events||[]
  const {flow,cost,rate,samples,prob,generic,low,high,timed}=wrpEstimate(d)
  const list={due:[],weak:[],backlog:[],longterm:[]},taken=new Set(),done=new Set(events.map(v=>v.id))
  const limits={weak:settings.weakDailyLimit,backlog:settings.backlogDailyLimit,longterm:settings.longTermDailyLimit}
  const minutes=day.budget?.minutes??settings.minutes,usedSec=Number(day.seconds)||0
  const ops=state.logs.reduce((s,v)=>s+(v.date===d),0)
  let usedSlots=0
  for(const x of events)if(Object.hasOwn(limits,x.slot)&&!x.invalidated&&!x.practice){
    limits[x.slot]--;usedSlots++
  }
  const recent=[],rechecks=[],wait=[],again=[],due=[],required=[],held=[]
  const pool={weak:[],verify:[],backlog:[],longterm:[],catchup:[]}
  const entries=new Map(state.wrongBook.filter(e=>e.active).map(e=>[e.wordId,e]))
  const half=new Map()
  if(d===todayStr())for(const [key,s] of Object.entries(state.sessions||{})){
    if(s.completed||s.roundCompleted)continue
    for(const [id,r] of Object.entries(s.roundRatings||{})){
      if(r?.phase1&&!r.phase2&&!r.invalidated&&!r.settled)half.set(id,key.split(':')[1]||'wrong')
    }
  }
  const late={weak:0,backlog:0,verify:0,longterm:0,catchup:0,again:0,due:0}
  const oldest=(k,date)=>{late[k]=Math.max(late[k],(Date.parse(d)-Date.parse(date))/86400000)}
  for(const w of state.words){
    const e=entries.get(w.id),[type,date]=normalTask(w,d),k=lane(e)
    const pending=w.recheckPending||e?.recheckPending
    const recheck=pending&&(pending.scheduledDate||e?.nextReviewDate||d)<=d
    const isDue=k&&ready(e,d,now)
    const base=date<=d
    if(base)oldest(type,date)
    if(isDue)oldest(k,e.nextReviewDate)
    if(pending){
      rechecks.push({w,date:pending.scheduledDate||e?.nextReviewDate||d,ready:!!recheck})
      if(!recheck)continue
    }
    // A separate retest blocks an incompatible core task until the retest is resolved.
    const special=k==='again'&&['instant','wait'].includes(e.step)
    const priority=type==='due'&&base
    const hasHalf=half.has(w.id)
    if(special&&!isDue){
      if(e.sameDayRetestAt<=Date.parse(d+'T23:59:59.999'))wait.push({w,k:'wait'})
      continue
    }
    let recentHard=false
    if(k==='weak'&&isDue&&wrpRecent(e,d)){
      recent.push({w,date:e.nextReviewDate,late:dateDiffDays(e.nextReviewDate,d)})
      recentHard=true
    }
    if(priority&&!special){due.push({w,k:'due'});continue}
    if(k==='again'&&isDue){again.push({w,k:e.step,e});continue}
    if(recheck){required.push({w,k:'weak'});continue}
    if(hasHalf){
      const slot=half.get(w.id)
      held.push({w,k:Object.hasOwn(limits,slot)?slot:group(k||type)})
      continue
    }
    if(isDue&&k!=='again'){
      const bonus=Math.min(6,(e.errorCount||0)+(e.weakCount||0))+Math.min(5,e.failures||0)+(e.credit?9:0)+(e.lastResult==='Again'?3:0)
      pool[k].push({w,k:group(k),date:e.nextReviewDate,p:Date.parse(e.nextReviewDate)/86400000-bonus,recent:recentHard})
    }
    if(base&&type!=='due'){
      const bonus=(w.lastFinalRating==='Again'?4:0)+(w.unscheduled?2:0)
      pool[type].push({w,k:'longterm',date,p:Date.parse(date)/86400000-bonus})
    }
  }
  again.sort((a,b)=>Number(['instant','wait'].includes(b.k))-Number(['instant','wait'].includes(a.k))||a.e.nextReviewDate.localeCompare(b.e.nextReviewDate))
  const yesterday=addDays(d,-1),urgency=date=>date===yesterday?0:date===d?1:2
  recent.sort((a,b)=>urgency(a.date)-urgency(b.date)||b.late-a.late)
  for(const [k,q] of Object.entries(pool))q.sort((a,b)=>Number(b.recent||0)-Number(a.recent||0)||(k==='weak'?a.p-b.p:a.date.localeCompare(b.date))||a.p-b.p||a.w.id.localeCompare(b.w.id))
  let expectedRounds=0,rawSec=0,baseRounds=0
  function estimate(k,part=1){
    const p=['instant','wait'].includes(k)?0:rate[k]??prob
    const extra=k==='instant'?1:2*p
    const seconds=part*(cost[k]||generic)+(k==='instant'?cost.wait:p*(cost.instant+cost.wait))
    return {seconds,rounds:part+extra}
  }
  function add(w,k,slot,part=1){
    if(w&&taken.has(w.id))return false
    if(w){taken.add(w.id);if(slot)list[slot].push(w)}
    const {seconds,rounds}=estimate(k,part)
    rawSec+=seconds;expectedRounds+=rounds;baseRounds+=part
    return true
  }
  for(const groupRows of [again,due,required,held,wait]){
    for(const {w,k} of groupRows){
      const slot=groupRows===again||groupRows===required?'weak':groupRows===wait?'':k
      if(add(w,k,slot,half.has(w.id)?.5:1)&&groupRows===held&&Object.hasOwn(limits,k))limits[k]--
    }
  }
  const reserve=Math.max(0,settings.dailyQuota-state.words.filter(w=>w.createdAt===d).length)
  for(let i=0;i<reserve;i++)add(null,'due')
  const mandatory=taken.size+reserve
  const buffer=rawSec*.05,requiredSec=rawSec+buffer
  const budget={mandatory,reserve,usedSec,minutes,ops,requiredSec,baseRounds,expectedRounds,buffer,
    range:[requiredSec*low/generic,requiredSec*high/generic],flow,rate,cost,samples,prob,generic,timed,late,
    waiting:wait.length,again:again.length,recent,rechecks,optional:0,held:held.length}
  const used=new Set([...done,...taken]),cap=Number(day.budget?.until||0)
  let voluntary=Math.max(0,cap-usedSlots-held.length)
  const batch=Math.max(1,settings.batchSize||5)
  function fill(arr,n){
    let count=0
    for(const {w,k} of arr){
      if(count>=n||budget.optional>=batch)break
      if(taken.has(w.id)||limits[k]<=0)continue
      const c=estimate(k)
      if(voluntary<=0&&(used.size+reserve+Number(!used.has(w.id))>settings.goal||
        usedSec+1.05*(rawSec+c.seconds)>minutes*60||
        ops+2*(expectedRounds+c.rounds)>settings.ops))continue
      add(w,k,k)
      used.add(w.id);limits[k]--;budget.optional++;count++;voluntary--
    }
    return count
  }
  // Reserve next available seats for yesterday's interrupted Hard deadlines;
  // these do not become permanent flags. Remaining recent candidates use age.
  const oldestRecent=pool.weak.filter(v=>v.recent).sort((a,b)=>urgency(a.date)-urgency(b.date)||a.p-b.p)
  const protectedSlots=batch>1?Math.min(2,batch-1):1
  fill(oldestRecent,protectedSlots)
  // Rotate the reserved pool by actual completed slots, not wall-clock days: this also
  // works if slack is available only on one weekday. Skip empty/paused pools.
  const rotation=['backlog','longterm','verify','catchup']
  let last=''
  for(const date of Object.keys(state.days).filter(x=>x<=d).sort().reverse()){
    const e=(state.days[date].events||[]).slice().reverse().find(v=>!v.invalidated&&['backlog','longterm'].includes(v.slot))
    if(e){last=e.tasks?.find(t=>group(t)===e.slot)||e.slot;break}
  }
  const index=rotation.indexOf(last)+1
  const order=rotation.slice(index).concat(rotation.slice(0,index))
  for(const k of order)if(fill(pool[k],1))break
  fill(pool.weak,batch)
  for(let i=0;i<batch&&budget.optional<batch;i++){
    let n=0
    for(const k of order)n+=fill(pool[k],1)
    if(!n)break
  }
  budget.allowExtra=Object.values(pool).some(q=>q.some(v=>!taken.has(v.w.id)&&limits[v.k]>0))
  budget.until=usedSlots+held.length+batch
  budget.totalSec=rawSec*1.05
  budget.totalRounds=expectedRounds
  budget.freeSec=minutes*60-usedSec-requiredSec
  Object.defineProperty(list,'budget',{value:budget})
  return list
}
let wrMinutesDraft=null
function plannerPanel(container,p=plan()){
  if(!container)return
  const b=p.budget,d=todayStr(),next=addDays(d,1),s=state.settings
  const tomorrow=plan(next,Date.parse(next+'T12:00:00')).budget
  const mins=x=>Math.round(x/60),line=text=>{const node=document.createElement('p');node.textContent=text;container.append(node)}
  container.replaceChildren()
  const title=document.createElement('strong')
  title.textContent='剩余任务与可用时间'
  container.append(title)
  line('必要 '+b.mandatory+' 词（含待录 '+b.reserve+'），预计 '+Math.ceil(b.expectedRounds)+' 轮、约 '+mins(b.requiredSec)+' 分钟，参考 '+mins(b.range[0])+'–'+mins(b.range[1])+' 分。')
  line('已用 '+mins(b.usedSec)+' / '+b.minutes+' 分钟，操作 '+b.ops+' / '+s.ops+'。'+
    (b.freeSec<0?'预计超出 '+Math.ceil(-b.freeSec/60)+' 分钟，必要任务保留，可分段完成。':'预计余 '+mins(b.freeSec)+' 分钟。')+
    '本批可选 '+b.optional+' 词；软目标 '+s.goal+' 词。')
  if(b.rechecks.length)line('待复核 '+b.rechecks.length+' 词：'+b.rechecks.slice(0,8).map(r=>r.w.word+'（'+r.date+'）').join('、')+'。到期优先，未做顺延。')
  if(b.recent.length)line('已到期近期 Hard '+b.recent.length+' 词，最久逾期 '+Math.max(...b.recent.map(r=>r.late))+' 天：'+b.recent.slice(0,12).map(r=>r.w.word).join('、')+'。受预算与普通上限约束，未做仍待处理。')
  line('最久逾期：普通 '+b.late.weak+' 天，积压/复核 '+Math.max(b.late.backlog,b.late.verify)+' 天，长期/补习 '+Math.max(b.late.longterm,b.late.catchup)+' 天。'+
    (Math.max(...Object.values(b.late))>=7?'已有任务等待至少一周，可在有余力时分批处理。':''))
  line('若从现在起不再作答，明日必要约 '+tomorrow.mandatory+' 词 / '+mins(tomorrow.requiredSec)+' 分钟，可选首批 '+tomorrow.optional+'。')
  line('估计：'+(b.timed>=12?'近 14 天成对计时中位数':'分类计时不足，沿用约值')+' '+b.generic.toFixed(1)+' 秒/轮；按类别预留复测及 5% 缓冲，区间仅作压力参考。')
  async function change(key,value,reason){
    if(reviewSubmitting||appLocked||todayStr()!==d)return showToast('请等待保存完成或刷新当日计划')
    const nextState=cloneValue(state)
    const day=nextState.days[d]
    if(!day)return showToast('请重新打开今日页')
    day.budget??={}
    const from=day.budget[key]??(key==='minutes'?nextState.settings.minutes:0)
    if(value===from){if(key==='minutes')wrMinutesDraft=null;return}
    day.budget[key]=value
    ;(day.changes??=[]).push({at:Date.now(),kind:'budget',reason,key,from,to:value,delta:0})
    container.querySelectorAll('button').forEach(btn=>btn.disabled=true)
    try{await saveState(nextState)}
    catch(e){showToast('今日调整未保存：'+e.message);container.querySelectorAll('button').forEach(btn=>btn.disabled=false);return}
    if(key==='minutes')wrMinutesDraft=null
    renderDashboard()
  }
  const button=(text,fn)=>{const btn=document.createElement('button');btn.className='btn small-btn';btn.textContent=text;btn.onclick=fn;container.append(btn)}
  button('仅调整今天分钟数',()=>{
    const input=prompt('只影响今天的可选任务，输入 1–1440 分钟',String(wrMinutesDraft?.date===d?wrMinutesDraft.value:b.minutes))
    if(input==null)return
    wrMinutesDraft={date:d,value:input}
    if(!Number.isInteger(+input)||+input<1||+input>1440)return showToast('请输入 1–1440 整数')
    return change('minutes',+input,'用户临时调整今日分钟数')
  })
  if(!b.optional&&b.allowExtra)button('自愿加做一批',()=>{
    if(confirm('忽略当前软预算，加做至多 '+s.batchSize+' 词，仍遵守各队列上限。仅今天有效。'))change('until',b.until,'用户确认额外一批')
  })
}
