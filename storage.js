// Schema 9: never reinterpret repaired events or normalize away extension fields.
let expectedStamp = '', checkpointTimer=0, checkpointDirty=false, writing=false;
// One foreground writer per tab, acquired before ANY asynchronous preparation.
// The owner covers the full operation (including rollback); a competing action
// must retry against fresh state. Never give a queued stale snapshot a new stamp.
let activeWriter=null, foregroundGeneration=0;
const retryWrite='正在保存其他操作，本次未提交，请稍后重试。'
async function withWriter(action){
  if(activeWriter)throw Error(retryWrite)
  const token=Symbol('foreground')
  activeWriter=token
  const page=document.body
  const inert=page?.inert
  try{
    if(page){page.inert=true;page.setAttribute?.('aria-busy','true')}
    return await action(token)
  }finally{
    activeWriter=null
    if(page){page.inert=!!inert;page.removeAttribute?.('aria-busy')}
    if(checkpointDirty&&!appLocked&&!reviewSubmitting)requestCheckpoint()
  }
}
// In older browsers without inert, ignore activation while a save is pending.
for(const type of ['click','beforeinput','submit','keydown']){
  document.addEventListener(type,event=>{
    if(!activeWriter)return
    event.preventDefault();event.stopImmediatePropagation()
  },true)
}
const stamp = m => m ? [m.revision,m.checksum,m.savedAt].join(':') : '';
function dbWriteCurrentAndMeta(envelope,meta){
  const baseStamp=expectedStamp
  return new Promise((resolve,reject)=>{
    if(!db)return reject(Error('IndexedDB 不可用，请先导出数据'));
    const tx=db.transaction([STORE_CURRENT,STORE_META],'readwrite');
    const store=tx.objectStore(STORE_META);
    let conflict=false;
    const check=store.get(META_KEY);
    check.onsuccess=()=>{
      if(stamp(check.result)!==baseStamp){conflict=true;tx.abort();return}
      tx.objectStore(STORE_CURRENT).put(envelope,CURRENT_STATE_KEY);
      store.put(meta,META_KEY);
    };
    tx.oncomplete=()=>{expectedStamp=stamp(meta);resolve()};
    tx.onabort=()=>reject(Error(conflict?'其他窗口已保存，当前操作未写入。请关闭旧窗口并刷新。':'事务中止：'+(tx.error?.message||'存储不可用')));
  })
}
function looksLikeMojibake(value){
  return /[\uFFFD\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]|(?:Ã|Â)[\u0080-\u00bf]|â(?:€|„|™)|(?:[äåæçèé][\u0080-\u00bf]{2})/.test(String(value))
}
function encodingIssues(words){
  const result=[]
  for(const w of words)for(const key of ['word','meaning','example','exampleMeaning','phonetic','tags']){
    const value=String(w[key]||'')
    if(looksLikeMojibake(value))result.push(w.word+' ['+key+'] '+JSON.stringify(value.slice(0,140)))
  }
  return result
}
function structuralIssues(x){
  const out=[],ids=new Set(),links=new Set(),forms=new Set()
  for(const w of x.words){
    const name=w.word||w.id||'空词'
    if(!w.id||ids.has(w.id))out.push(name+' ID 重复或缺失')
    ids.add(w.id)
    const form=canonicalWord(w.word)
    if(!form||!String(w.meaning||'').trim()||forms.has(form))out.push(name+' 词面重复或缺少词义')
    forms.add(form)
    for(const k of ['createdAt','nextReviewDate'])if(!validDay(w[k]))out.push(name+' '+k+' 日期无效')
    if(!Array.isArray(w.reviewedOnDates)||w.reviewedOnDates.some(t=>!validDay(t)))out.push(name+' reviewedOnDates 日期无效')
    if(!Number.isInteger(w.scheduleStage)||w.scheduleStage<0||w.scheduleStage>=x.settings.intervals.length)out.push(name+' 阶段无效')
    if(w.meaningGroups!=null&&(!Array.isArray(w.meaningGroups)||w.meaningGroups.some(g=>!Array.isArray(g?.senses))))out.push(name+' 释义组无效')
    if(w.recheckPending&&!validDay(w.recheckPending.scheduledDate))out.push(name+' 待复核日期无效')
  }
  for(const e of x.wrongBook){
    if(!ids.has(e.wordId)||links.has(e.wordId))out.push(e.wordId+' 错词关联缺失或重复')
    links.add(e.wordId)
    if(!validDay(e.nextReviewDate)||e.step==='wait'&&!(e.sameDayRetestAt>0))out.push(e.wordId+' 恢复日期无效')
    if(e.recheckPending&&!validDay(e.recheckPending.scheduledDate))out.push(e.wordId+' 待复核日期无效')
    if(e.active&&e.source==='recent'&&!['instant','wait','chain','final','hard'].includes(e.step))out.push(e.wordId+' 恢复阶段无效')
  }
  return out
}
function currentDiagnostics(x){
  const ids=new Set(x.words.map(w=>w.id))
  const orphan=x.logs.filter(l=>l.wordId&&!ids.has(l.wordId))
  return [...structuralIssues(x),...encodingIssues(x.words),...(orphan.length?['历史日志指向不在库的词 '+orphan.length+' 条（含手动删除）']:[])]
}
function qualify(raw){
  const {exportMetadata,...data}=raw
  if(Number(data.schema)>9||Number(exportMetadata?.schemaVersion)>9)throw Error('不能导入未来数据格式')
  if(![8,9].includes(data.schema))throw Error('版本号异常')
  if(!Array.isArray(data.logs)||!Array.isArray(data.wrongBook)||!Array.isArray(data.settings?.intervals)||!data.days)throw Error('备份结构不完整')
  const s=data.settings
  if(!Number.isInteger(s.batchSize)||s.batchSize<1||!s.intervals.includes(0)||!s.intervals.some(n=>n>30)||s.intervals.some(n=>!Number.isInteger(n)||n<0||n>36500))throw Error('批量大小或间隔异常')
  if(Object.entries(data.days).some(([d,v])=>!validDay(d)||!Array.isArray(v?.events)))throw Error('每日事件或日期无效')
  const problems=structuralIssues(data)
  if(problems.length)throw Error(problems.slice(0,4).join('；')+'。原始数据未改，请先核查。')
  return {...data,schema:9,sessions:data.sessions||{}}
}
function checkFile(parsed){
  const {exportMetadata,...data}=parsed
  const meta=exportMetadata||parsed.metadata
  const payload=exportMetadata?data:parsed.state||parsed
  if(Number(meta?.schemaVersion)>9||Number(payload.schema)>9)throw Error('需要更新版本，禁止覆盖')
  if(meta?.checksum&&checksumState(payload)!==meta.checksum)throw Error('校验不符，已拒绝写入')
  if(meta?.wordCount!=null&&meta.wordCount!==payload.words.length||meta?.logCount!=null&&meta.logCount!==payload.logs.length)throw Error('备份计数不一致')
}
function diagnosticsText(x){
  const issues=currentDiagnostics(x)
  const count=k=>x.wrongBook.filter(e=>lane(e)===k).length
  return '当前结构 '+x.schema+' · 普通 '+count('weak')+' · Again '+count('again')+' · 历史 '+count('backlog')+' · 复核 '+count('verify')+
   ' · 补习 '+x.words.filter(w=>w.catchupPending).length+'（原日期未知 '+x.words.filter(w=>w.unscheduled).length+'） · 旧日志缺 ID '+x.logs.filter(l=>!l.wordId).length+
   ' · 当前异常/可疑 '+issues.length+'。'+issues.slice(0,30).join('；')+' 旧迁移诊断（非当前异常）：日期 '+(x.repair?.badDates??'—')+' / 遗漏 '+(x.repair?.missing??'—')+' / 补习 '+(x.repair?.queued??'—')
}
function noteChange(x,kind,from,to,reason,delta=0){
  const today=todayStr()
  const day=x.days[today]??={events:[],seconds:0,size:x.words.length,before:inventory(today,Date.now())}
  ;(day.changes??=[]).push({at:Date.now(),kind,reason,from,to,delta})
}
function weakSize(x){return x.wrongBook.filter(e=>e.active&&e.source==='recent').length}
const DRAFT9='wr9-current-card'
function requestCheckpoint(){
  if(!state?.sessions||appLocked||reviewSubmitting||!currentRevision)return
  checkpointDirty=true
  // Crash journal only for uncommitted UI evidence. Never reapply over another revision.
  try{
    const body={rev:currentRevision,stamp:expectedStamp,sessions:state.sessions,clockStops:state.clockStops}
    sessionStorage.setItem(DRAFT9,JSON.stringify({body,checksum:checksumState(body)}))
  }catch{}
  clearTimeout(checkpointTimer)
  checkpointTimer=setTimeout(flushCheckpoint,1500)
}
async function flushCheckpoint(){
  if(!checkpointDirty||reviewSubmitting||appLocked||writing||activeWriter)return
  checkpointDirty=false
  try{await saveState(state,{checkpoint:true})}catch(e){checkpointDirty=true;showToast('暂存失败：'+e.message)}
}
function restoreCheckpoint(){
  let journal
  try{journal=JSON.parse(sessionStorage.getItem(DRAFT9))}catch{}
  const b=journal?.body
  if(b&&b.rev===currentRevision&&b.stamp===expectedStamp&&checksumState(b)===journal.checksum){
    state.sessions=b.sessions
    if(b.clockStops)state.clockStops=b.clockStops
  }
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)setTimeout(flushCheckpoint,0)})
window.addEventListener('pagehide',()=>{if(!reviewSubmitting)flushCheckpoint()})

