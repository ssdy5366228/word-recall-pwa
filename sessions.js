// A cursor indexes the complete batch, including already settled cards.
// Retests can still claim those IDs: deletion and review ownership are different.
function sessionReferencesWord(id){
  return [reviewSession,wrongBookSession,...Object.values(state.sessions||{})].some(s=>
    s&&!s.completed&&!s.roundCompleted&&
    [s.queueIds,s.orderedIds,s.currentPoolIds,s.remedialIds,...Object.values(s.batchOrders||{})]
      .some(ids=>Array.isArray(ids)&&ids.includes(id)))
}

// A queue owns only unfinished cards. A settled ID may have a distinct retest.
function pendingIds(s){
  if(!s||s.completed||s.roundCompleted)return []
  if(s.type==='wrongbook'){
    const offset=s.batchIndex*s.batchSize
    const seen=s.phase===2?(s.batchOrders?.[(s.remedialRound||0)+'_'+s.batchIndex]||[]).slice(0,s.wordIndex):[]
    return s.queueIds.slice(offset).filter(id=>!seen.includes(id)&&!s.roundRatings?.[id]?.invalid&&!s.roundRatings?.[id]?.phase2)
  }
  return (s.currentPoolIds||s.queueIds).filter(id=>!s.roundRatings[id]?.phase2&&!s.roundRatings[id]?.invalid)
}
// Revalidate only untouched previews. A hint, reveal, typed draft or any
// direction already scored pins the session, including its exact batch order.
function isOptionalPreview(key,s){
  return ['today:weak','today:backlog','today:longterm','wrong'].includes(key)&&
    s?.queueIds?.length&&!s.completed&&!s.roundCompleted&&s.phase===1&&
    !s.wordIndex&&!s.batchIndex&&!s.remedialRound&&!s.inputValue&&!s.showAnswer&&
    !s.usedHint&&!s.forcedAgain&&!s.selectedRating&&!s.invalidReason&&!s.reason&&
    !Object.keys(s.roundRatings||{}).length
}
function releaseStalePreviews(){
  if(reviewSubmitting)return
  let p,changed=false
  for(const [key,s] of Object.entries(state.sessions)){
    if(!isOptionalPreview(key,s))continue
    const live=key==='wrong'?wrongBookSession:reviewSession?.contextKey===key?reviewSession:null
    if(live&&!isOptionalPreview(key,live))continue
    p??=plan()
    const words=key==='wrong'?[...weakQueue(p),...p.backlog.filter(w=>!p.weak.length||w.id!==p.budget.offer?.id)]:key==='today:weak'?weakQueue(p):p[key.slice(6)]
    const ids=new Set(words.map(w=>w.id))
    if(s.queueIds.every(id=>ids.has(id)))continue
    // Rebuild on entry from the planner, including all still-required work.
    delete state.sessions[key]
    if(key==='wrong')wrongBookSession=null
    else if(live)reviewSession=null
    changed=true
  }
  if(changed)requestCheckpoint()
}
function available(words,key){
  const held=new Set(Object.entries(state.sessions).flatMap(([k,s])=>k===key?[]:pendingIds(s)))
  return words.filter(w=>!held.has(w.id))
}
function weakQueue(p){return p.budget.offer?.k==='weak'&&p.weak.length>1?p.weak.filter(w=>w.id!==p.budget.offer.id):p.weak}
function allowedWrong(){const p=plan();return available([...weakQueue(p),...p.backlog.filter(w=>!p.weak.length||w.id!==p.budget.offer?.id)],'wrong')}
function stash(s,checkpoint=true){
  if(!s||!state.sessions)return
  const key=s.type==='wrongbook'?'wrong':s.contextKey
  if(!key)return
  if(s.completed||s.roundCompleted||!s.queueIds.length)delete state.sessions[key]
  else state.sessions[key]=cloneValue(s)
  if(checkpoint)requestCheckpoint()
}
function persistNormalReviewSession(){
  if(!reviewSubmitting&&reviewSession)stash(reviewSession)
}
function restoreNormalReviewSession(key=getReviewContextKey()){
  releaseStalePreviews()
  const s=state.sessions[key]
  return s?.queueIds?.length&&!s.completed?cloneValue(s):null
}
function ensureNormalReviewSession(){
  const key=getReviewContextKey()
  if(reviewSession?.contextKey!==key)reviewSession=restoreNormalReviewSession(key)
  else if(reviewSession.phase===1)releaseStalePreviews()
  if(!reviewSession||!reviewSession.queueIds.length){startNormalReviewSession();return}
  const s=reviewSession
  if(key!=='today:due'||s.phase!==1||s.remedialRound||s.completed)return
  const extra=available(plan().due,key).filter(w=>!s.queueIds.includes(w.id))
  if(extra.length){
    const ids=buildStableNormalOrder(extra)
    s.queueIds.push(...ids);s.orderedIds.push(...ids);s.currentPoolIds.push(...ids)
  }
}
function ensureWrongBookSession(){
  releaseStalePreviews()
  if(!wrongBookSession)wrongBookSession=cloneValue(state.sessions.wrong||null)
  if(!wrongBookSession?.queueIds.length)startWrongBookSession()
}
function claim(key){
  if(reviewSubmitting)return
  if(key==='wrong'){switchTab('wrongbook');return}
  const [type,mode]=key.split(':')
  activateNormalReviewTask(type==='batch'?'due':mode,type==='batch'?{type,sourceDate:mode}:{type:'today'})
  switchTab('review')
}
function retests(){
  return state.wrongBook.filter(e=>e.active&&!(e.recheckPending?.scheduledDate>todayStr())&&['wait','instant'].includes(e.step)&&isRecoveryDue(e))
}
function drawResume(){
  const box=document.getElementById('resumePanel')
  box.replaceChildren()
  for(const [k,s] of Object.entries(state.sessions)){
    const n=pendingIds(s).length
    if(!n||!startedSession(s))continue
    const b=document.createElement('button')
    b.className='btn'
    const name=k==='wrong'?'错词本':k.startsWith('batch:')?'日历 '+k.slice(6):getReviewModeLabel(k.slice(6))
    b.textContent=isOptionalPreview(k,s)?name+' · 预释放未作答，进入时按当前余量核对':
      '续做 '+name+' · '+(s.phase===1?'英中':'中英剩 '+n)+(s.sessionDate!==todayStr()?'（跨日，按完成日排期）':'')
    if(s.phase===1)b.textContent+=' · 双向未完成 '+n+'，英中未评 '+pendingIds(s).filter(id=>!s.roundRatings[id]?.phase1).length
    b.onclick=()=>claim(k);box.append(b)
  }
  updateRetests()
}
function updateRetests(){
  if(!state.days||reviewSubmitting)return
  const waiting=state.wrongBook.filter(e=>e.active&&!(e.recheckPending?.scheduledDate>todayStr())&&e.step==='wait'&&e.sameDayRetestAt>Date.now())
  const due=retests(),left=Math.ceil(Math.min(...waiting.map(e=>e.sameDayRetestAt-Date.now()))/1000)
  const msg='Again 待计时 '+waiting.length+(waiting.length?' · 最早 '+Math.floor(left/60)+'分'+left%60+'秒':'')+' · 已释放未完成 '+due.length
  document.querySelectorAll('.wr-retests').forEach(el=>{
    el.hidden=!(waiting.length+due.length)
    const here=document.querySelector('#wrongbook.active')?wrongBookSession:document.querySelector('#review.active')?reviewSession:null
    const onCard=here&&due.some(e=>pendingIds(here).includes(e.wordId))
    if(el.dataset.msg===msg&&el.dataset.current===String(!!onCard))return
    el.dataset.current=String(!!onCard)
    el.dataset.msg=msg;el.textContent=msg
    if(due.length&&!onCard){
      const b=document.createElement('button');b.className='btn';b.textContent='现在补测'
      b.onclick=()=>{
        const ids=new Set(retests().map(e=>e.wordId))
        const owner=Object.entries(state.sessions).find(([k,s])=>pendingIds(s).some(id=>ids.has(id)))
        claim(owner?.[0]||'today:again')
      }
      el.append(b)
    }
  })
}
let lastRelease=''
setInterval(()=>{
  if(document.hidden||!state.days||reviewSubmitting||activeWriter)return
  updateRetests()
  const k=todayStr()+':'+retests().map(x=>x.wordId).join()
  if(k!==lastRelease&&document.querySelector('#dashboard.active'))renderDashboard()
  lastRelease=k
},1000)

function scorePair(s,item,result,wrong){
  const id=item.id,w=state.words.find(x=>x.id===id),log=state.logs[0],d=todayStr()
  const mode=wrong?'wrong':reviewContext.type==='batch'?'batch':normalReviewMode==='again'?'weak':normalReviewMode
  const e=getWrongEntry(id),before=e?.step||''
  Object.assign(log,{wordId:id,date:d,at:Date.now(),reason:s.reason||'',revealed:s.showAnswer,
    invalidated:!!s.invalidReason,mode,before,sessionDate:s.sessionDate})
  recordDirection(s,item,result,log,mode,before)
  if(s.phase===1){result.firstLog=log.id;result.firstDate=d}
  else{
    if(!result.phase1||!result.firstLog)throw Error('首方向证据缺失，不能自动结算')
    log.pair=result.firstLog
    log.spelling=!s.forcedAgain&&!!log.inputValue&&!getEnglishCheckResult(log.inputValue,w.word).isCorrect
  }
  if(s.invalidReason){
    result.invalid=true;result.invalidated=true
    const previous=e?.recheckPending||w.recheckPending
    const mark={reason:s.invalidReason,reportedDate:d,scheduledDate:addDays(d,1),originalRecoveryDate:previous?.originalRecoveryDate||e?.nextReviewDate||w.nextReviewDate}
    ;(e||w).recheckPending=mark
    log.invalidReason=mark.reason
    const ev={uid:result.firstLog,id,at:log.at,r:'Invalid',a:result.phase1,b:result.phase2||'',from:lane(e),to:lane(e),before,after:before,delta:0,tasks:[],flags:['无效待复核'],mode,slot:'',date:d,firstDate:result.firstDate,invalidated:true,invalidReason:mark.reason,partial:s.phase===1}
    attachEvidence(ev,result,log)
    dayData().events.push(ev)
  }else if(s.phase===2){
    const r=worseRating(result.phase1,result.phase2)
    let ev=settle(w,r,result.hint1||result.hint2,result.firstLog,mode)
    if(!ev)throw Error('该任务已结算或未到期，未重复写入')
    // In v6.2 a pending phase-1 hint had already been counted.
    if(!ev.practice)w.hintUseCount=(w.hintUseCount||0)+Number(!!result.hint1&&!!result.firstDate)+Number(!!result.hint2)
    if(ev.practice)log.practice=true
    Object.assign(ev,{date:d,firstDate:result.firstDate||s.sessionDate,a:result.phase1,b:result.phase2,spelling:log.spelling,giveUp:!!(result.forced1||result.forced2),reason:log.reason})
    attachEvidence(ev,result,log)
    v3Finish(ev,s.offer,ev.skipped)
    log.addedToWrongBook=ev.delta===1
  }
  s.reason='';s.invalidReason='';s.skipped=false
  dayData().after=inventory(d,Date.now())
}
function enhanceCard(wrong){
  const s=wrong?wrongBookSession:reviewSession
  const box=document.getElementById(wrong?'wrongbookReviewBox':'reviewBox')
  box.querySelector('.wr-tools')?.remove()
  if(!s||s.completed||s.roundCompleted||!s.queueIds.length||box.classList.contains('hidden'))return
  const {item}=getSessionBatch(s)
  if(!item)return
  cardIdentity(s,item.id);stash(s)
  const input=document.getElementById(wrong?'wrongbookInputEnglish':'reviewInputEnglish')
  if(input)input.readOnly=s.showAnswer
  const el=document.createElement('div')
  el.className='wr-tools'
  const render=wrong?renderWrongBook:renderReview
  if(s.phase===2&&coverMode&&!s.showAnswer){
    const b=document.createElement('button');b.className='btn';b.textContent=s.shortPrompt?'展开完整题目（不计提示）':'只看前两字'
    b.onclick=()=>{s.shortPrompt=!s.shortPrompt;render()}
    el.append(b)
  }
  const reasons=['题面不完整或有歧义','音频失败或不可辨','软件中断','其他']
  const issue=document.createElement('details')
  issue.innerHTML='<summary>题目 / 音频有问题</summary><p>可先展开题面或重播。仍无法有效作答？标无效将保留证据，次日双向复核，不扣分。</p>'
  reasons.forEach(reason=>{
    const b=document.createElement('button');b.className='btn';b.textContent=reason
    b.onclick=()=>{
      if(!confirm('标记无效：'+reason+'？本轮不推进，明天复核。'))return
      runReviewSubmission(wrong?'wrongbook':'normal',async()=>{
        s.invalidReason=reason
        if(wrong)await finishWrongBookReviewStep('Invalid')
        else await finishNormalReviewStep('Invalid',false)
      })
    }
    issue.append(b)
  })
  if(s.showAnswer){
    const sel=document.createElement('select')
    sel.innerHTML='<option value="">错误原因（可选）</option>'+['词义','提取','拼写','混淆','听辨','提示'].map(x=>'<option>'+x+'</option>').join('')
    sel.value=s.reason||'';sel.onchange=()=>{s.reason=sel.value;stash(s)}
    el.append(sel)
    if(s.phase===2&&s.usedHint&&!s.autoAgainReady&&!s.forcedAgain){
      const hard=box.querySelector('[data-action="hard"]')
      if(hard){
        const fn=hard.onclick
        if(!allowSpellingException())hard.remove()
        else hard.onclick=()=>{
          if(!confirm('已经独立想到整词，只用提示确认拼写？依赖提示才提取整词请取消并选 Again。'))return
          const why=prompt('请输入 Hard 例外原因')
          if(why?.trim()){s.exception=why.trim().slice(0,160);s.reason||='提示';fn()}
        }
      }
      const text=document.createElement('p')
      text.textContent=englishHintGuide()+'。'
      el.append(text)
    }
    if(s.phase===1){
      if((trialOn('grading')||s.senses)&&item.meaningGroups?.length)sensePanel(s,item,el)
      else showGroups(item,el)
    }
  }
  el.append(issue);box.append(el)
  if(s.phase===2&&s.showAnswer){
    const target=box.querySelector(wrong?'#wrongbookActions':'#ratingWrap')
    if(target)target.before(el)
  }
}
function renderReview(){renderBasicReview();enhanceCard(false);audioCardChanged();if(trialOn('timer')&&!reviewSubmitting)tView()}
function renderWrongBook(){renderBasicWrongBook();enhanceCard(true);audioCardChanged();if(trialOn('timer')&&!reviewSubmitting)tView()}
function moveWrongCursor(s){
  do{
    const {batch,batches}=getSessionBatch(s)
    if(++s.wordIndex>=batch.length){
      s.wordIndex=0
      if(s.phase===1)s.phase=2
      else{
        s.phase=1
        if(++s.batchIndex>=batches.length){s.roundCompleted=true;return}
      }
    }
  }while(s.phase===2&&s.roundRatings[getSessionBatch(s).item?.id]?.invalid)
}


function maskLatin(text){
  return String(text||'').replace(/[\p{Script=Latin}\p{M}]+(?:['’-][\p{Script=Latin}\p{M}]+)*/gu,'＿')
}
function cardIdentity(s,id){
  s.instances??={}
  return s.instances[id+':'+s.phase+':'+(s.remedialRound||0)]??=uuid()
}
function suggestSense(a,hint=false,forced=false,invalid=false){
  if(invalid)return 'Invalid'
  if(forced||a?.confused)return 'Again'
  const rows=a?.groups||[],A=rows.filter(g=>g.level==='A')
  const mark=g=>a.marks[g.id]||'U'
  if(!A.length||A.some(g=>mark(g)==='U')||!hint&&rows.some(g=>mark(g)==='H'))return ''
  if(!A.some(g=>mark(g)==='I'))return 'Again'
  if(A.some(g=>mark(g)!=='I')||a.struggle)return 'Hard'
  return a.fast&&!hint&&rows.every(g=>mark(g)==='I'||g.level==='C'&&['U','F'].includes(mark(g)))?'Easy':'Good'
}
function weakB(w,g){
  const marks=[]
  for(const d of Object.keys(state.days).sort()){
    const first=state.days[d].events.find(e=>e.id===w.id&&wrTest(e))
    const a=first?.senses
    if(!a||a.version!==(w.groupVersion??0))continue
    const v=a.marks[g.id]
    if(['I','H','F','W'].includes(v))marks.push(v)
  }
  let weak=false
  for(let i=1;i<marks.length;i++){
    const span=marks.slice(Math.max(0,i-2),i+1)
    if(span.slice(-2).every(v=>v==='I'))weak=false
    else if(span.length===3&&span.filter(v=>v!=='I').length>=2)weak=true
  }
  return weak
}
function sensePanel(s,w,host){
  const a=s.senses??={groups:cloneValue(w.meaningGroups),version:w.groupVersion??0,marks:{},fast:false}
  const panel=document.createElement('div');panel.className='sensePanel';host.append(panel)
  const result=document.createElement('strong'),inputs=[]
  function update(){
    for(const [g,input] of inputs)input.value=a.marks[g.id]||'U'
    result.textContent='建议：'+(suggestSense(a,s.usedHint,s.forcedAgain)||'手评或补充 A 组')+' · 仍须确认'
    stash(s)
  }
  function button(name,fn){
    const b=document.createElement('button');b.className='btn small-btn';b.textContent=name
    b.onclick=()=>{fn();draw()};panel.append(b)
  }
  function draw(){
    inputs.length=0;panel.replaceChildren()
    for(const [label,levels,fast] of [['A/B 快速独立','AB',true],['A/B 正常独立','AB',false],['只确认 A','A',false],['清除','',false]]){
      button(label,()=>{
        a.fast=fast;a.struggle=a.confused=false
        a.marks=Object.fromEntries(a.groups.map(g=>[g.id,levels.includes(g.level)?'I':'U']))
      })
    }
    for(const g of a.groups){
      const label=document.createElement('label'),input=document.createElement('select')
      const mask=v=>coverMode?maskLatin(v):v
      label.textContent=[g.level,mask(g.pos),mask(g.senses.join(' / ')),mask(g.usage),g.weak?'人工薄弱':'',g.level==='B'&&weakB(w,g)?'反复薄弱 · 本次强化':'',!coverMode&&g.example,!coverMode&&g.exampleMeaning].filter(Boolean).join(' · ')
      for(const [k,v] of Object.entries({U:'未评估',I:'独立',H:'提示后',F:'遗忘',W:'记错'})){
        const o=document.createElement('option');o.value=k;o.textContent=k+' '+v;o.disabled=k==='H'&&!s.usedHint;input.append(o)
      }
      input.onchange=()=>{if(input.value!=='H'||s.usedHint)a.marks[g.id]=input.value;update()}
      label.append(input);panel.append(label);inputs.push([g,input])
    }
    for(const [key,name] of [['struggle','核心吃力'],['confused','整词混淆'],['fast','快速回忆']]){
      const label=document.createElement('label'),b=document.createElement('input')
      b.type='checkbox';b.checked=!!a[key];b.onchange=()=>{a[key]=b.checked;update()}
      label.append(b,name);panel.append(label)
    }
    panel.append(result);update()
  }
  draw()
}
function confirmSense(s,r){
  if(s.phase!==1||!s.senses)return true
  const suggestion=suggestSense(s.senses,s.usedHint,s.forcedAgain)
  if(s.senses.confused&&r!=='Again'){showToast('整词混淆请选 Again，或标记题面无效');return false}
  const order=['Again','Hard','Good','Easy']
  if(suggestion&&order.indexOf(r)>order.indexOf(suggestion)){
    const note=prompt('高于建议 '+suggestion+'，请说明改判原因')
    if(!note?.trim())return false
    s.override=note.trim().slice(0,240)
  }else s.override=''
  return true
}
function recordDirection(s,item,result,log,mode,before){
  const id=cardIdentity(s,item.id)
  log.instance=id;log.groupVersion=item.groupVersion??0;log.override=s.override||''
  log.englishException=s.exception||'';log.skipped=!!s.skipped
  if(trialOn('timer'))tEvidence(log,before||mode,id)
  if(s.phase===1){
    result.skipped=!!s.skipped
    result.firstReason=log.reason;result.instance=id
    const a=s.senses||{groups:cloneValue(item.meaningGroups||[]),version:log.groupVersion,marks:{}}
    for(const g of a.groups)a.marks[g.id]??='U'
    a.suggested=s.senses?suggestSense(a,s.usedHint,s.forcedAgain,s.invalidReason):''
    a.confirmed=log.rating;a.override=log.override;a.instance=id;a.hint=log.usedHint
    log.senses=result.senses=cloneValue(a)
  }
  s.senses=null;s.override='';s.exception=''
}
function attachEvidence(ev,r,log){
  Object.assign(ev,{senses:r.senses,firstInstance:r.instance,secondInstance:r.phase2?log.instance:null,
    reasons:[r.firstReason||'',r.phase2?log.reason:''],hint1:r.hint1,hint2:r.hint2,englishException:log.englishException,
    skipped:!!(r.skipped||log.skipped)})
}


function startedSession(s){
  return !!(s&&!s.completed&&!s.roundCompleted&&(s.phase===2||s.usedHint||s.showAnswer||s.inputValue||s.reason||s.manualStart||s.invalidReason||s.forcedAgain||Object.keys(s.roundRatings||{}).length))
}
function sessionKeyFor(id){
  return Object.entries(state.sessions||{}).find(([k,s])=>pendingIds(s).includes(id))?.[0]
}
function routeMode(key,p=plan()){
  const ids=key==='again'?retests().map(e=>e.wordId):(p[key]||[]).map(w=>w.id)
  const current='today:'+key
  if(startedSession(state.sessions[current]))return current
  if(key==='weak'&&retests().length)return sessionKeyFor(retests()[0].wordId)||'today:again'
  return ids.length&&ids.every(id=>sessionKeyFor(id))?sessionKeyFor(ids[0]):current
}
function nextAction(p){
  const active=Object.entries(state.sessions).find(([k,s])=>startedSession(s)&&pendingIds(s).length)
  const again=retests()
  if(again.length)return sessionKeyFor(again[0].wordId)||'today:again'
  if(active)return active[0]
  const offer=p.budget.offer
  const key=p.due.length?'due':p.weak.some(w=>w.id!==offer?.id)?'weak':offer?.k||['weak','backlog','longterm'].find(k=>p[k].length)
  return key?routeMode(key,p):''
}
function actionButtonLabel(key){
  const session=state.sessions[key]
  const resume=startedSession(session)&&pendingIds(session).length>0
  return (resume?'继续':'开始')+' · '+actionLabel(key)
}
function actionLabel(key){
  return key==='wrong'?'错词本':key.startsWith('batch:')?'日历批次':getReviewModeLabel(key.slice(6))
}
function progressLine(p){
  const day=dayData(),readyIds=new Set(Object.values(p).flat().map(w=>w.id))
  const active=new Set(Object.values(state.sessions).filter(startedSession).flatMap(pendingIds))
  const release=day.release3??={initial:[...readyIds],ids:[]}
  release.ids=Array.from(new Set([...release.ids,...readyIds]))
  const marked=p.budget.rechecks.filter(x=>x.ready).length
  const valid=day.events.filter(wrValid)
  return '当前可做 '+new Set([...readyIds,...active]).size+' · 进行中 '+active.size+' · 等待 '+p.budget.waiting+
    ' · 已释放补测 '+retests().length+' · 到期待复核 '+marked+' · 有效完成 '+uniq(valid)+' 词 · 初始可做 '+release.initial.length+'，后来释放 +'+(release.ids.length-release.initial.length)+'（按词去重）'
}
function drawTrial(p){
  const div=document.getElementById('trialBanner')
  const key=nextAction(p)
  div.innerHTML='<strong>今日推荐</strong><p>'+progressLine(p)+'</p>'
  if(key){
    const b=document.createElement('button');b.className='btn primary';b.textContent=actionButtonLabel(key)
    b.onclick=()=>claim(key);div.append(b)
  }
  const note=document.createElement('p');note.className='small muted'
  note.textContent=state.trial?'调度 V3 '+(trialOn('scheduler')?'开':'关')+' · 计时 V2 '+(trialOn('timer')?'开':'关')+' · 义项建议 '+(trialOn('grading')?'开':'关')+' · 弹性 '+(trialOn('flex')?'开':'关'):
    '新版试行功能尚未启用。可在设置中分项启用，弹性默认关闭。'
  div.append(note)
  tCorrections(div)
}
function trialSettings(){
  const el=document.getElementById('trialSettings')
  if(!el||!el.replaceChildren||!document.createTextNode)return
  el.replaceChildren()
  const options={scheduler:'调度 V3 · 优先检查独立旧词',timer:'计时 V2 · 缺测预留和等待',grading:'逐义项建议 V1 · 仅核对后自报',flex:'弹性 · 合格时最多 50 分钟（默认关）'}
  const inputs={}
  for(const [k,title] of Object.entries(options)){
    const label=document.createElement('label'),c=document.createElement('input')
    c.type='checkbox';c.checked=state.trial?trialOn(k):k!=='flex';c.id='feature-'+k;inputs[k]=c
    label.append(c,title);el.append(label)
  }
  const b=document.createElement('button');b.className='btn primary';b.textContent='确认试行选项'
  b.onclick=async()=>{
    const next=cloneValue(state),flags=Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,v.checked]))
    if(flags.flex&&(!flags.timer||!flags.scheduler))return showToast('弹性需要调度 V3 和计时 V2')
    if(!confirm('按勾选启用或关闭试行功能，不改个人间隔、配额和旧成绩。确认？'))return
    const previous=state.trial||null
    next.trial={...previous,...flags,version:APP_VERSION_NUMBER,changedAt:Date.now()}
    if(flags.scheduler)next.trial.start??=todayStr()
    noteChange(next,'试行开关',previous,next.trial,APP_VERSION_NUMBER)
    try{await saveState(next,{snapshotReason:'切换试行前'})}catch(e){return showToast(e.message)}
    location.reload()
  }
  el.append(b)
}

