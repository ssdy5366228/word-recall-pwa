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
  const reliable=trialOn('timer')?new Set(state.logs.filter(l=>l.timing?.reliable).map(l=>l.instance)):null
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
      if((!reliable||reliable.has(e.firstInstance)&&reliable.has(e.secondInstance))&&spans&&new Set(spans.map(x=>x.pass)).size===2){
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
  const minutes=day.budget?.minutes??settings.minutes,usedSec=wrUsed(day)
  const ops=state.logs.reduce((s,v)=>s+(v.date===d),0)
  let usedSlots=0
  for(const x of events)if(Object.hasOwn(limits,x.slot)&&!x.invalidated&&!x.practice){
    limits[x.slot]--;usedSlots++
  }
  const recent=[],rechecks=[],wait=[],again=[],due=[],required=[],held=[]
  const pool={weak:[],verify:[],backlog:[],longterm:[],catchup:[]}
  const entries=new Map(state.wrongBook.filter(e=>e.active).map(e=>[e.wordId,e]))
  const half=new Map(),pinned=new Map()
  if(d===todayStr())for(const [key,s] of Object.entries(state.sessions||{})){
    if(s.completed||s.roundCompleted)continue
    if(trialOn('scheduler')&&typeof startedSession==='function'&&startedSession(s))for(const id of pendingIds(s))pinned.set(id,key.split(':')[1]||'wrong')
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
    if(hasHalf||pinned.has(w.id)){
      const slot=half.get(w.id)||pinned.get(w.id)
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
  if(trialOn('scheduler')){
    v3Opportunity({pool,budget,limits,used,taken,list,d,day,settings,estimate,add,voluntary,usedSlots})
  }else{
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
  }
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
  if(b.policy){
    const x=b.policy
    line('V3 · 第 '+x.age+' 天 · '+(x.high?'强减量':x.recovering?'恢复':'正常')+' · 安全预留 '+x.margin+' 秒 · 今日普通旧词 '+b.oldCount+'/'+b.oldLimit+'。'+b.reason)
    line('首测 Again '+x.errors+'，预计次日额外恢复（Again 专项和待复核，剔除正常重叠） '+x.tomorrow+'。补位保护 '+(x.extra?'条件初筛通过':'关闭')+'；弹性 '+(x.flex?'可用':'未启用或条件不满足')+'。'+(x.q.bad?'缺测超过 10%，暂停两者。':''))
  }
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
    if(confirm('忽略当前软预算，加做至多 '+(trialOn('scheduler')?1:s.batchSize)+' 词，仍遵守各队列上限。仅今天有效。'))change('until',b.until,'用户确认额外一批')
  })
}

// V3 uses a completed primary seat, never a secondary task, as its cursor.
function trialOn(k){return !!state.trial?.[k]}
function wrUsed(day={}){
  const t=day.time2||{}
  return Math.max(0,(day.seconds||0)+(t.block||0)+(t.reserve||0)+(t.confirmed||0)-(t.away||0))
}
function firstAgain(day){
  const seen=new Set()
  let n=0
  for(const e of day.events||[])if(wrTest(e)&&!seen.has(e.id)){
    seen.add(e.id);if(e.r==='Again')n++
  }
  return n
}
function nextRecovery(d){
  const next=addDays(d,1),entries=new Map(state.wrongBook.filter(e=>e.active).map(e=>[e.wordId,e]))
  return state.words.filter(w=>{
    const e=entries.get(w.id),[kind,date]=normalTask(w,next)
    if(kind==='due'&&date<=next)return false
    const mark=w.recheckPending||e?.recheckPending
    return mark?mark.scheduledDate<=next:e?.source==='recent'&&e.againRecovery===true&&ready(e,next,Date.parse(next+'T23:59:59'))
  }).length
}
function quality(d){
  let n=0,missing=0
  for(const log of state.logs)if(log.date===d&&log.wordId){
    n++;if(!log.timing?.reliable)missing++
  }
  return {n,missing,bad:n>=20&&missing*10>n}
}
function v3Policy(d,day,settings){
  const start=state.trial.start,age=1+dateDiffDays(start,d),y=addDays(d,-1)
  const get=dt=>state.days[dt]||{}
  const week=end=>Array.from({length:7},(_,i)=>get(addDays(end,-i)))
  const over=j=>!j.v3?.flex&&j.budget?.minutes==null&&wrUsed(j)>(j.v3?.base??settings.minutes)*60
  function metrics(rows){
    const minutes=rows.reduce((n,j)=>n+wrUsed(j),0)/60
    const errors=rows.reduce((n,j)=>n+firstAgain(j),0)
    const high=rows.filter(over).length
    const full=rows.every(j=>j.v3?.observed&&j.events?.some(wrValid))
    const net=rows.flatMap(j=>j.events||[]).filter(wrValid).reduce((n,e)=>n+e.delta,0)
    return {full,minutes,errors,net,low:full&&high<=2&&minutes<315&&errors<=29,
      heavy:full&&(high>=3||minutes>=322||errors>=32)}
  }
  let margin=110,days=2
  for(let i=7;i<age;i+=7){
    const w=metrics(week(addDays(start,i-1)))
    if(w.heavy){margin=Math.min(140,margin+10);days=Math.max(0,days-1)}
    if(w.low){margin=Math.max(110,margin-10);days=Math.min(2,days+1)}
  }
  const prev=week(y),recent=metrics(prev),prior=get(y)
  const errors=firstAgain(day),tomorrow=nextRecovery(d),q=quality(d)
  const high=!!day.v3?.high||errors>=6||tomorrow>=19||wrUsed(prior)>3000||over(prior)&&over(get(addDays(d,-2)))
  const recovering=!high&&!!prior.v3?.high
  const healthy=!high&&!recovering&&errors<4&&tomorrow<15&&!q.bad&&trialOn('timer')
  const complete=recent.full&&prev.every(j=>j.v3.timer&&!j.v3.bad)
  const flex=healthy&&trialOn('flex')&&day.budget?.minutes==null&&settings.minutes===45&&
    complete&&recent.low&&prev.every(j=>j.v3.pressure)&&!day.v3?.extra&&
    (day.v3?.flex||prev.slice(0,6).filter(j=>j.v3?.flex).length<days)
  const extra=age>=8&&healthy&&complete&&!day.v3?.flex&&!day.v3?.extra
  return {age,margin:margin+(high?60:0),days,high,recovering,errors,tomorrow,q,recent,flex:!!flex,extra:!!extra}
}
function v3Opportunity(ctx){
  const {pool,budget:b,limits,used,taken,list,d,day,settings:s,estimate,add,voluntary,usedSlots}=ctx
  const policy=v3Policy(d,day,s)
  b.policy=policy
  const history=Object.keys(state.days).filter(t=>t>=state.trial.start&&t<=d).sort().flatMap(t=>state.days[t].events).filter(wrValid)
  const today=(day.events||[]).filter(wrValid)
  const rotated=history.filter(e=>e.rotation)
  const old=today.filter(e=>e.independentOld)
  const weak=today.filter(e=>e.independentWeak&&!e.skipped)
  const tested=new Set(history.filter(e=>e.tasks?.some(t=>group(t)==='longterm')).map(e=>e.id))
  const extraN=history.filter(e=>e.extraLong).length
  const longN=rotated.filter(e=>e.rotation==='longterm').length
  const hasRoom=r=>!taken.has(r.w.id)&&limits[r.k]>0
  const combine=(a,b)=>[...a,...b].sort((x,y)=>x.date.localeCompare(y.date)||x.w.id.localeCompare(y.w.id))
  const histories=combine(pool.backlog,pool.verify).filter(hasRoom)
  const long=combine(pool.longterm,pool.catchup).filter(hasRoom)
  const longIds=new Set(long.map(r=>r.w.id))
  const merged=r=>longIds.has(r.w.id)||['longterm','catchup'].includes(normalTask(r.w,d)[0])&&normalTask(r.w,d)[1]<=d
  const rank=r=>r.recent?0:merged(r)&&!tested.has(r.w.id)?1:2
  const candidates=pool.weak.filter(hasRoom).sort((a,b)=>rank(a)-rank(b)||a.p-b.p)
  const w=candidates[0]
  // Exhausting today's quota does not clear inventory or turn a merged word into a bonus.
  const weakStock=pool.weak // zero quota suspends claims, never erases due inventory
  const busy=new Set([...weakStock,...(s.backlogDailyLimit>0?[...pool.backlog,...pool.verify]:[])].map(r=>r.w.id))
  const independent=long.filter(r=>!busy.has(r.w.id))
  const fresh=independent.find(r=>!tested.has(r.w.id)&&!r.w.unscheduled&&!r.w.catchupPending&&r.w.scheduleStage<=s.intervals.findIndex(n=>n>30)&&dateDiffDays(r.date,d)<7)
  const standard=longN%3===2&&fresh||independent[0]
  const preferLong=rotated.at(-1)?.rotation==='backlog'
  const nextOld=preferLong?standard||histories[0]:histories[0]||standard
  const ordinary=old.filter(e=>!e.extraLong)
  const cap=policy.age<=3?1:2
  const oldAllowed=ordinary.length<cap
  const last=today.filter(e=>!e.skipped&&(e.independentWeak||e.independentOld&&!e.extraLong)).at(-1)
  const oldFirst=!last||last.independentWeak
  const supplement=policy.extra&&(
    !weakStock.length&&old.filter(e=>e.independentOld==='longterm').length<2||
    w&&ordinary.length===2&&weak.length>=3&&!w.recent&&!merged(w)&&policy.recent.minutes<315&&policy.recent.net<=0)
  const overdue=independent.filter(r=>!w||dateDiffDays(r.date,d)>=90)
  const bonus=supplement&&(extraN%2&&overdue.find(r=>tested.has(r.w.id)||r.w.scheduleStage>s.intervals.findIndex(n=>n>30))||overdue[0])
  const normal=oldAllowed&&nextOld
  const seats=[oldFirst&&normal,!w&&normal,bonus,w,normal].filter(Boolean)
  const held=Object.entries(state.sessions||{}).some(([key,z])=>!z.completed&&!z.roundCompleted&&
    (z.inputValue||z.showAnswer||z.usedHint||Object.keys(z.roundRatings||{}).length)&&
    (z.currentPoolIds||z.queueIds||[]).some(id=>!z.roundRatings?.[id]?.phase2&&!z.roundRatings?.[id]?.invalid))
  b.reason=held?'请先续做已开始的队列':!seats.length?(!oldAllowed?'普通旧词机会已用完':'无合资格候选或独立上限已满'):''
  b.deferrals={}
  for(const key of ['backlog','longterm']){
    b.deferrals[key]=!limits[key]||limits[key]<0?'独立上限已到或已暂停':!oldAllowed?'当日普通旧词上限已到':!(key==='backlog'?histories:independent).length?'无独立候选（可合并的不重复领取）':''
  }
  b.oldCount=ordinary.length;b.oldLimit=cap
  b.allowExtra=!!seats.length&&!held
  b.until=usedSlots+1
  b.pressure=pool.longterm.length+pool.catchup.length+pool.verify.length+pool.backlog.length>0
  if(held)return
  for(const seat of seats){
    const {w:word,k}=seat,extra=seat===bonus&&seat!==normal,c=estimate(k)
    const total=b.usedSec+b.requiredSec+1.05*c.seconds+policy.margin
    const auto=total>b.minutes*60
    if(b.ops+2*(b.expectedRounds+c.rounds)>s.ops){b.reason='操作余量不足';continue}
    if(!voluntary&&used.size+b.reserve+Number(!used.has(word.id))>s.goal){b.reason='达到去重软目标';continue}
    if(extra&&(total>Math.min(45,b.minutes)*60||day.v3?.flex)){b.reason='补位需在 45 分钟内且未使用弹性';continue}
    if(auto&&!voluntary&&(!policy.flex||total>3000)){b.reason='时间余量不足（含安全预留）';continue}
    if(!add(word,k,k))continue
    b.optional=1;b.offer={id:word.id,k,extra,flex:!!(auto&&!voluntary),date:d}
    for(const key of ['backlog','longterm'])if(key!==k&&!b.deferrals[key])b.deferrals[key]='轮换中，当前机会为'+titles[k]
    b.reason=extra?'额外长期补位':k==='weak'?'普通薄弱机会':'独立旧词机会'
    break
  }
}
function v3Observe(d=todayStr()){
  if(!trialOn('scheduler'))return
  const j=dayData(d),p=v3Policy(d,j,state.settings),v=j.v3??={}
  Object.assign(v,{observed:true,base:state.settings.minutes,timer:trialOn('timer'),bad:p.q.bad,
    high:p.high,recovering:p.recovering,margin:p.margin,pressure:state.words.some(w=>{const [k,date]=normalTask(w,d);return k!=='due'&&date<=d})})
}
function v3Finish(ev,offer,skip){
  if(!trialOn('scheduler')||!wrValid(ev))return
  const d=ev.date||todayStr(),day=dayData(d)
  if(offer?.id===ev.id&&offer.date===d){
    ev.seat=offer
    if(offer.flex)(day.v3??={}).flex=true
    if(offer.extra){ev.extraLong=true;(day.v3??={}).extra=true}
  }
  if(!ev.recheck&&ev.mode!=='batch'&&ev.tasks.some(t=>group(t)===ev.slot)){
    if(['backlog','longterm'].includes(ev.slot)){
      ev.independentOld=ev.slot
      if(!skip&&!ev.extraLong)ev.rotation=ev.slot
    }else if(ev.slot==='weak')ev.independentWeak=true
  }
  v3Observe(d)
}
