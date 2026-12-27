// Draft teaching examples only. Never pre-assign them to a real card.
const examples63={
  view:[['A','n.','景色|视野'],['A','n.','观点'],['B','v.','查看|看待'],['B','短语','鉴于'],['B','短语','有做…的打算']],
  lodge:[['A','n.','小屋|旅舍'],['A','v.','暂住'],['B','v.','存放'],['B','v.','正式提出'],['B','v.','卡住']],
  fairly:[['A','adv.','相当地'],['A','adv.','公平地'],['B','adv.','合理地'],['B','adv.','简直']],
  reverse:[['A','v.','反转'],['A','v.','倒车'],['B','v.','撤销'],['B','n.','挫折'],['B','n.','背面'],['A','adj.','相反的']],
  step:[['A','n.','台阶'],['A','n.','脚步'],['A','n.','步骤|措施'],['B','n.','阶段'],['A','v.','迈步|踩']],
  ethics:[['A','n.','行为准则|道德规范'],['A','n.','伦理']],
  versus:[['A','prep.','以…为对手'],['A','prep.','与…相对|相比']]
}
let draftGroups=[]
function loadGroups(w){
  draftGroups=cloneValue(w.meaningGroups||[])
  const host=document.getElementById('groupsBody')
  document.getElementById('groupsEditor').open=false
  function drawGroups(){
    host.replaceChildren()
    function button(label,action){
      const b=document.createElement('button');b.className='btn';b.type='button';b.textContent=label;b.onclick=action;host.append(b)
    }
    for(const g of draftGroups){
      const wrap=document.createElement('fieldset')
      wrap.innerHTML='<legend>同一记忆点</legend><select aria-label="级别"><option>A</option><option>B</option><option>C</option></select>'
      const level=wrap.querySelector('select');level.value=g.level;level.onchange=()=>g.level=level.value
      for(const [key,title] of Object.entries({pos:'词性',senses:'同义中文，用 | 分隔',usage:'搭配或用法',example:'例句',exampleMeaning:'例句翻译',basis:'分级依据',weak:'本义仍薄弱',confirmed:'已人工确认'})){
        const label=document.createElement('label'),input=document.createElement('input');label.textContent=title
        if(['weak','confirmed'].includes(key)){input.type='checkbox';input.checked=!!g[key];input.onchange=()=>g[key]=input.checked}
        else{
          input.value=key==='senses'?g.senses.join('|'):g[key]||''
          input.oninput=()=>g[key]=key==='senses'?input.value.split('|').map(s=>s.trim()).filter(Boolean):input.value.trim()
        }
        label.append(input);wrap.append(label)
      }
      host.append(wrap)
      button('移除此组',()=>{draftGroups=draftGroups.filter(x=>x!==g);drawGroups()})
    }
    button('＋ 添加释义组',()=>{draftGroups.push({id:uuid(),level:'A',senses:[],confirmed:false});drawGroups()})
    const sample=examples63[canonicalWord(w.word)]
    if(!draftGroups.length&&Array.isArray(sample))button('载入试点建议（待审核）',()=>{
      draftGroups=sample.map(([level,pos,text])=>({id:uuid(),level,pos,senses:text.split('|'),basis:'6.3 试点建议，待结合原文审核',confirmed:false}));drawGroups()
    })
  }
  drawGroups()
}
function saveGroups(w){
  if(!draftGroups.length&&!w.meaningGroups)return true
  if(draftGroups.some(g=>!g.senses.length)){showToast('请填写每组中文或移除空组');return false}
  if(JSON.stringify(w.meaningGroups)!==JSON.stringify(draftGroups)){
    w.meaningGroups=cloneValue(draftGroups)
    w.groupVersion=(w.groupVersion||0)+1
    w.groupStatus=!draftGroups.length?'未分级':draftGroups.every(x=>x.confirmed)?'人工确认':'待审核'
  }
  return true
}
function showGroups(w,host){
  for(const g of w.meaningGroups||[]){
    const p=document.createElement('p')
    p.textContent=[g.level,coverMode?maskLatin(g.pos):g.pos,coverMode?maskLatin(g.senses.join(" / ")):g.senses.join(" / "),g.weak?'此义薄弱':'',g.confirmed?'':'待审核',coverMode?'':g.usage,coverMode?'':g.example,coverMode?'':g.exampleMeaning].filter(Boolean).join(' · ')
    host.append(p)
  }
}
function bindGroups(){
  document.getElementById('groupPatch').onchange=async ev=>{
    const file=ev.target.files[0];ev.target.value='';if(!file)return
    try{
      const {next,n}=applyGroupPatch(JSON.parse(await file.text()))
      if(!n)return showToast('已应用，无变化')
      if(!confirm('将更新 '+n+' 词的分组版本，不替换词库和日程。继续？'))return
      noteChange(next,'义项迁移',0,n,'用户确认')
      await saveState(next,{snapshotReason:'义项迁移前'});renderAll();showToast('已迁移 '+n+' 词')
    }catch(e){showToast('未迁移：'+e.message)}
  }
  document.getElementById('appendFile').onchange=async ev=>{
    const file=ev.target.files[0];ev.target.value='';if(!file)return
    try{
      const rows=JSON.parse((await file.text()).replace(/^\uFEFF/,''))
      if(!Array.isArray(rows)||!rows.length)throw Error('请提供 [{word,meaning,...}] 数组；完整备份请使用恢复入口')
      const next=cloneValue(state)
      const known=new Set(next.words.map(w=>canonicalWord(w.word)))
      let n=0
      for(const row of rows){
        if(!row?.word?.trim()||!row?.meaning?.trim())throw Error('新词缺少单词或释义')
        const name=canonicalWord(row.word)
        if(known.has(name))continue
        known.add(name)
        const {word,meaning,example,exampleMeaning,phonetic,tags,meaningGroups}=row
        if(meaningGroups&&(!Array.isArray(meaningGroups)||meaningGroups.some(g=>!Array.isArray(g.senses))))throw Error('分组须为带 senses 数组的对象')
        const gs=meaningGroups?.map(g=>({...g,id:g.id||uuid()}))
        if(gs?.length)validateGroups(gs)
        const fresh=normalizeWord({word,meaning,example,exampleMeaning,phonetic,tags,createdAt:todayStr(),nextReviewDate:todayStr()})
        const reserved=new Set([...Object.keys(fresh),'id','meaningGroups','groupVersion','groupStatus','reviewedOnDates','lastReviewDate','recheckPending','coreFinished','unscheduled'])
        const extra=Object.fromEntries(Object.entries(row).filter(([k])=>!reserved.has(k)))
        next.words.push({...extra,...fresh,...(gs?.length?{meaningGroups:gs,groupVersion:row.groupVersion??1,groupStatus:row.groupStatus??'待审核'}:{})});n++
      }
      if(!n)return showToast('均为已有词')
      if(!confirm('追加 '+n+' 个新词，跳过重复 '+(rows.length-n)+' 个？'))return
      await saveState(next,{snapshotReason:'追加新词前'});renderAll();showToast('新词已加入今日任务')
    }catch(err){showToast('未追加：'+err.message)}
  }
}
// Dedicated explicit patch, no date or word-text changes.
function validateGroups(gs){
  const ids=new Set()
  if(!Array.isArray(gs)||!gs.length)throw Error('缺少分组')
  for(const g of gs){
    if(!g||typeof g.id!=='string'||!g.id.trim()||ids.has(g.id)||!['A','B','C'].includes(g.level)||
      !Array.isArray(g.senses)||!g.senses.length||g.senses.some(t=>typeof t!=='string'||!t.trim()))throw Error('分组 ID、级别或释义异常')
    ids.add(g.id)
  }
}
function applyGroupPatch(input){
  if(input?.kind!=='meaningGroups-v2'||!Array.isArray(input.changes)||!input.changes.length)throw Error('请选择专用分组补丁')
  const next=cloneValue(state),seen=new Set()
  let n=0
  for(const row of input.changes){
    const w=next.words.find(x=>x.id===row.wordId)
    if(!w||w.word!==row.word||seen.has(w.id))throw Error('词 ID、拼写不符或重复')
    seen.add(w.id);validateGroups(row.meaningGroups)
    if(row.to!==row.from+1||!Number.isInteger(row.from)||row.from<0)throw Error('分组版本必须逐次升级')
    // Patch changes grouping only. Existing human flags belong to the local group ID.
    const incoming=row.meaningGroups.map(g=>{
      const old=w.meaningGroups?.find(v=>v.id===g.id)
      const copy={...g}
      for(const key of ['confirmed','weak'])if(old&&Object.hasOwn(old,key))copy[key]=old[key]
      return copy
    })
    if(w.groupVersion===row.to&&JSON.stringify(w.meaningGroups)===JSON.stringify(incoming))continue
    if((w.groupVersion??0)!==row.from||sessionReferencesWord(w.id)||JSON.stringify(w.meaningGroups||[])!==JSON.stringify(row.previous))throw Error(w.word+' 版本或原组冲突，或队列未完成')
    if((w.meaningGroups||[]).some(g=>!row.meaningGroups.some(r=>r.id===g.id)))throw Error('不可移除已有组 ID')
    const updated=incoming.map(g=>({...w.meaningGroups?.find(v=>v.id===g.id),...g}))
    if(JSON.stringify(updated)!==JSON.stringify(incoming))throw Error('请提供完整分组，原扩展字段须保留且顺序一致')
    w.meaningGroups=updated
    w.groupStatus=updated.every(g=>g.confirmed===true)?'人工确认':'待审核'
    w.groupVersion=row.to;n++
  }
  return {next,n}
}
