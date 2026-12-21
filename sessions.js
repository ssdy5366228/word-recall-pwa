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
    return s.queueIds.slice(offset).filter(id=>!seen.includes(id))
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
    const words=key==='wrong'?[...p.weak,...p.backlog]:p[key.slice(6)]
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
function allowedWrong(){const p=plan();return available([...p.weak,...p.backlog],'wrong')}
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
    if(!n)continue
    const b=document.createElement('button')
    b.className='btn'
    const name=k==='wrong'?'错词本':k.startsWith('batch:')?'日历 '+k.slice(6):getReviewModeLabel(k.slice(6))
    b.textContent=isOptionalPreview(k,s)?name+' · 预释放未作答，进入时按当前余量核对':
      '续做 '+name+' · '+(s.phase===1?'英中':'中英')+' 剩 '+n+(s.sessionDate!==todayStr()?'（跨日，按完成日排期）':'')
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
    if(el.dataset.msg===msg)return
    el.dataset.msg=msg;el.textContent=msg
    if(due.length){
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
setInterval(()=>{if(!document.hidden)updateRetests()},1000)

function scorePair(s,item,result,wrong){
  const id=item.id,w=state.words.find(x=>x.id===id),log=state.logs[0],d=todayStr()
  const mode=wrong?'wrong':reviewContext.type==='batch'?'batch':normalReviewMode==='again'?'weak':normalReviewMode
  const e=getWrongEntry(id),before=e?.step||''
  Object.assign(log,{wordId:id,date:d,at:Date.now(),reason:s.reason||'',revealed:s.showAnswer,
    invalidated:!!s.invalidReason,mode,before,sessionDate:s.sessionDate})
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
    dayData().events.push(ev)
  }else if(s.phase===2){
    const r=worseRating(result.phase1,result.phase2)
    let ev=settle(w,r,result.hint1||result.hint2,result.firstLog,mode)
    if(!ev)throw Error('该任务已结算或未到期，未重复写入')
    // In v6.2 a pending phase-1 hint had already been counted.
    if(!ev.practice)w.hintUseCount=(w.hintUseCount||0)+Number(!!result.hint1&&!!result.firstDate)+Number(!!result.hint2)
    if(ev.practice)log.practice=true
    Object.assign(ev,{date:d,firstDate:result.firstDate||s.sessionDate,a:result.phase1,b:result.phase2,spelling:log.spelling,giveUp:!!(result.forced1||result.forced2),reason:log.reason})
    log.addedToWrongBook=ev.delta===1
  }
  s.reason='';s.invalidReason=''
  dayData().after=inventory(d,Date.now())
}
function enhanceCard(wrong){
  const s=wrong?wrongBookSession:reviewSession
  const box=document.getElementById(wrong?'wrongbookReviewBox':'reviewBox')
  box.querySelector('.wr-tools')?.remove()
  if(!s||s.completed||s.roundCompleted||!s.queueIds.length||box.classList.contains('hidden'))return
  const {item}=getSessionBatch(s)
  if(!item)return
  if(wrong)stash(s)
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
    if(s.phase===2&&s.usedHint){
      const hard=box.querySelector('[data-action="hard"]')
      if(hard){
        const fn=hard.onclick
        if(state.settings.hintHardException===false)hard.remove()
        else hard.onclick=()=>{
          const why=prompt('英文提示后默认建议 Again。若属于 Hard 例外，请写一句原因。')
          if(why?.trim()){s.reason='提示 · Hard 例外：'+why.trim().slice(0,160);fn()}
        }
      }
      const text=document.createElement('p')
      text.textContent=englishHintGuide()+'。'
      el.append(text)
    }
    showGroups(item,el)
  }
  el.append(issue);box.append(el)
  if(s.phase===2&&s.showAnswer){
    const target=box.querySelector(wrong?'#wrongbookActions':'#ratingWrap')
    if(target)target.before(el)
  }
}
function renderReview(){renderBasicReview();enhanceCard(false);audioCardChanged()}
function renderWrongBook(){renderBasicWrongBook();enhanceCard(true);audioCardChanged()}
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

