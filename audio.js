// Word Recall 6.3.0-beta.4. This script runs after the app's media/cache helpers.
// Only playback requests can change the shared output. Prefetch never plays audio.
const wrPronunciation = (() => {
  const budgetMs = 4800, backupMs = 950;
  const memory = new Map(), misses = new Map(), pending = new Map();
  const labels = {cache:'本机缓存', static:'站点 MP3', dictionary:'词典音频', direct:'词典直连', system:'系统备用'};
  const clock = () => Date.now();
  let active = null, opening = null, card = '', prefetchJob = null, lastMessage = '';
  let serial = 0, lastStatus = null;
  const stopped = () => new Error('cancelled');
  const cancelIfStopped = signal => {if (signal.aborted) throw stopped()};
  const keyOf = (word,locale) => locale + ':' + normalizePronunciationWord(word);
  const language = () => state.settings.pronunciationLocale || 'en-US';
  const shortError = e => ['timeout','invalid-media','empty','missing','not-playing','offline','tts-unavailable','tts-failed','cancelled'].includes(e?.message) ||
    /^http-\d+$/.test(e?.message) ? e.message : e?.name || 'unknown';

  // Reject at the deadline even if a system media promise or Cache Storage hangs.
  function timed(work, ms, signal) {
    return new Promise((resolve,reject) => {
      if (signal?.aborted) return reject(stopped());
      let done = false;
      const finish = (ok,value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort',abort);
        (ok ? resolve : reject)(value);
      };
      const abort = () => finish(false,stopped());
      const timer = setTimeout(() => finish(false,new Error('timeout')),Math.max(0,ms));
      signal?.addEventListener('abort',abort,{once:true});
      try { Promise.resolve(work()).then(v=>finish(true,v), e=>finish(false,e)) }
      catch(e){ finish(false,e) }
    });
  }

  // Share each URL fetch, including fetches already in the small prefetch queue.
  // A subscriber leaving must not cancel a remaining subscriber's playback.
  async function get(url, kind, ms, signal) {
    cancelIfStopped(signal);
    const key = kind+':'+url;
    let task = pending.get(key);
    if (!task) {
      const controller = new AbortController();
      task = {controller, readers:0};
      pending.set(key,task);
      task.promise = timed(async()=>{
        const response = await fetch(url,{
          credentials:kind==='static'?'same-origin':'omit',
          cache:kind==='static'?'default':'no-store',
          signal:controller.signal
        });
        if(!response.ok) throw Error('http-'+response.status);
        if(kind==='lookup') return response.json();
        const blob = await response.blob();
        if(!blob?.size || /^(text\/|application\/(?:json|xml))/i.test(blob.type)) throw Error('invalid-media');
        return blob;
      },ms,controller.signal).finally(()=>{
        if(pending.get(key)===task) pending.delete(key);
        controller.abort();
      });
    }
    task.readers++;
    try { return await timed(()=>task.promise,ms,signal) }
    finally {
      if(--task.readers===0 && pending.get(key)===task){
        pending.delete(key);task.controller.abort();
      }
    }
  }

  function remember(word,locale,blob,write=true) {
    const key = keyOf(word,locale);
    memory.delete(key); memory.set(key,blob);
    if(memory.size>24) memory.delete(memory.keys().next().value);
    if(write && 'caches' in window){
      // Persistence is best-effort. Neither playback nor scoring waits for it.
      Promise.resolve().then(async()=>{
        const cache = await caches.open(AUDIO_CACHE_NAME);
        if(memory.get(key)===blob) await cache.put(pronunciationCacheRequest(word,locale),
          new Response(blob,{headers:{'Content-Type':blob.type||'audio/mpeg'}}));
      }).catch(()=>{});
    }
  }

  async function cached(word,locale,signal) {
    const found = memory.get(keyOf(word,locale));
    if(found) return found;
    return timed(async()=>{
      const primary = await getCachedPronunciationBlob(word,locale);
      if(primary || !('caches' in window)) return primary;
      const store = await caches.open('word-recall-static-audio');
      for(const path of getStaticPronunciationCandidates(word,locale)) {
        const hit = await store.match(path);
        if(hit?.ok) return hit.blob();
      }
      return null;
    },200,signal);
  }

  function markMissing(key) {
    misses.set(key,clock()+15000);
    if(misses.size>128) misses.delete(misses.keys().next().value);
  }

  // Separate from example lookup's long deadline. CORS failure can still yield
  // a playable media URL, so offer direct HTML playback as the last MP3 source.
  async function* candidates(job,staticOnly=false) {
    const {word,locale,signal,key,errors,retry} = job;
    const failure = (stage,e) => { cancelIfStopped(signal);errors.push(stage+':'+shortError(e)) };
    if(!retry) {
      let hit;
      try { hit=await cached(word,locale,signal) } catch(e){ failure('cache',e) }
      if(hit?.size) yield {source:'cache',blob:hit};
    }
    cancelIfStopped(signal);
    if(retry || !(misses.get('s:'+key)>clock())) {
      for(const url of getStaticPronunciationCandidates(word,locale)) {
        let blob;
        try { blob=await get(url,'static',700,signal) } catch(e){failure('static',e)}
        if(blob) yield {source:'static',blob};
      }
      markMissing('s:'+key);
    }
    if(staticOnly || (!retry && misses.get('d:'+key)>clock())) return;
    cancelIfStopped(signal);
    if(navigator.onLine===false){errors.push('dictionary:offline');return}
    try {
      const entries = await get(DICTIONARY_API_BASE+encodeURIComponent(normalizePronunciationWord(word)),'lookup',750,signal);
      const urls = [...new Set(selectDictionaryPronunciations(entries,locale).map(x=>x.audioUrl))].slice(0,2);
      if(!urls.length) throw Error('missing');
      for(const audioUrl of urls) {
        let blob;
        try { blob=await get(audioUrl,'dictionary',760,signal) } catch(e){failure('dictionary',e)}
        if(blob) yield {source:'dictionary',blob};
      }
      yield {source:'direct',audioUrl:urls[0]};
    } catch(e) {failure('lookup',e)}
    markMissing('d:'+key);
  }

  function haltOutput(){
    try{ window.speechSynthesis?.cancel() }catch{}
    const a=activePronunciationAudio;
    if(a){
      try {a.pause();a.loop=false;a.removeAttribute('src');a.load()}catch{}
    }
    if(activePronunciationObjectUrl){
      try{URL.revokeObjectURL(activePronunciationObjectUrl)}catch{}
      activePronunciationObjectUrl='';
    }
  }

  // Use an unmuted, silent PCM WAV through the SAME HTMLAudioElement as speech.
  // No indefinite permission wait; a stale unlock cannot pause the next card.
  function silence() {
    const bytes=new Uint8Array(844), v=new DataView(bytes.buffer);
    const text=(offset,s)=>[...s].forEach((ch,i)=>{bytes[offset+i]=ch.charCodeAt(0)});
    text(0,'RIFF');v.setUint32(4,836,true);text(8,'WAVEfmt ');
    v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);
    v.setUint32(24,8000,true);v.setUint32(28,8000,true);v.setUint16(32,1,true);
    v.setUint16(34,8,true);text(36,'data');v.setUint32(40,800,true);bytes.fill(128,44);
    return 'data:audio/wav;base64,'+btoa(String.fromCharCode(...bytes));
  }
  function unlock({force=false}={}) {
    if(opening) return opening.promise;
    if(!force && !pronunciationOutputNeedsWarmup()) return Promise.resolve(true);
    const ticket=opening={controller:new AbortController()};
    const signal=ticket.controller.signal;
    ticket.promise=timed(async()=>{
      const a=getSharedPronunciationAudio();
      a.pause();a.loop=true;a.muted=false;a.src=silence();
      await a.play();cancelIfStopped(signal);
      await new Promise(resolve=>setTimeout(resolve,PRONUNCIATION_WARMUP_MS));
      return true;
    },750,signal).catch(()=>false).then(ok=>{
      if(opening!==ticket) return false;
      opening=null;
      try {activePronunciationAudio.pause();activePronunciationAudio.loop=false}catch{}
      pronunciationAudioUnlocked=ok;
      if(ok) lastPronunciationActivityAt=clock();
      return ok;
    });
    return ticket.promise;
  }

  function nowCard() {
    const normal=document.getElementById('review')?.classList.contains('active');
    const wrong=document.getElementById('wrongbook')?.classList.contains('active');
    if(!normal && !wrong) return null;
    const session=normal ? reviewSession : wrongBookSession;
    if(!session || session.completed || session.roundCompleted) return {blocked:true};
    const {item}=getSessionBatch(session);
    if(!item) return {blocked:true};
    const kind=normal?'normal':'wrong';
    return {kind,item,session,blocked:session.phase!==1&&!session.showAnswer,
      key:[kind,session.contextKey,session.sessionDate,session.remedialRound,session.phase,item.id].join(':')};
  }
  function permitted(word,auto) {
    if(document.hidden) return false;
    const c=nowCard();
    if(!c) return !auto;
    if(c.blocked || normalizePronunciationWord(c.item.word)!==normalizePronunciationWord(word)) return false;
    return !auto || (c.session.phase===1 && !c.session.showAnswer && state.settings.autoPronounce &&
      (c.kind==='wrong'||reviewAudioEnabled));
  }

  // Do not print the English word, request URL or raw exception in the prompt.
  function status(message='',extra=false) {
    lastMessage=message;
    const c=nowCard();
    const id='wr-audio-status';
    let panel=document.getElementById(id);
    if(!c || c.blocked || c.key!==card || !message) {
      panel?.remove();
      if(!c && extra && message) showToast(message);
      return;
    }
    const target=document.getElementById(c.kind==='normal'?'reviewPrompt':'wrongbookReviewBox');
    if(!target) return;
    if(!panel) {
      panel=document.createElement('div');
      panel.id=id;panel.className='small muted';panel.setAttribute('role','status');
      (target.closest('.prompt-row') || target.querySelector('.prompt-row') || target).after(panel);
    }
    panel.textContent=message+' ';
    for(const [text,options] of [['重试 MP3',{retry:true}],['系统备用',{system:true}]]){
      if(!extra && (options.retry || message.startsWith('系统备用'))) continue;
      const button=document.createElement('button');
      button.type='button';button.className='btn small-btn';button.textContent=text;
      button.onclick=()=>{if(nowCard()?.key===c.key)speak(c.item.word,options)};
      panel.append(button);
    }
  }
  function emit(job,phase,at,source) {
    try {window.dispatchEvent(new CustomEvent('wr-audio',{detail:{phase,at,id:job.id,source,wordId:job.wordId}}))} catch{}
  }
  function finish(job,ok,source,cancelled=false) {
    if(job.done) return;
    job.done=true;
    const endAt=clock(), {id,wordId,auto,at,errors}=job;
    const row={id,wordId,auto,source,at,endAt,cacheHit:source==='cache',ok,cancelled,errors,
      callbackMs:Math.max(0,endAt-at),audibleMs:null,startedAt:ok?endAt:null,latencyMs:ok?Math.max(0,endAt-at):null};
    emit(job,'end',endAt,source);
    // These diagnostics ride on the next normal save, not a racing DB write.
    if(state.days && !appLocked) {
      const d=dayData(formatDate(new Date(at)));
      (d.audio??=[]).push(row);
    }
    if(cancelled) return;
    lastStatus=row;
    status(ok?labels[source]+' · '+row.latencyMs+' ms':'未能起播。请重试或标记题目/音频有问题。',!ok||source==='system');
  }
  function stop({invalidate=false}={}) {
    autoSpeakScheduleSerial++;
    if(invalidate){lastAutoSpokenKey='';card='';cancelPreload()}
    if(opening){opening.controller.abort();opening=null}
    if(active){
      const old=active;active=null;
      old.controller.abort();
      finish(old,false,'cancelled',true);
    }
    haltOutput();
    lastMessage='';lastStatus=null;
    document.getElementById('wr-audio-status')?.remove();
  }

  async function playMedia(job,result,limit) {
    const {signal}=job;
    cancelIfStopped(signal);
    const a=getSharedPronunciationAudio();
    a.pause();a.loop=false;a.muted=false;
    if(result.blob){
      activePronunciationObjectUrl=URL.createObjectURL(result.blob);
      a.src=activePronunciationObjectUrl;
    }else a.src=result.audioUrl;
    // play() resolves when actual playback starts, not at HTTP completion.
    await timed(()=>a.play(),limit,signal);
    cancelIfStopped(signal);
    pronunciationAudioUnlocked=true;
    lastPronunciationActivityAt=clock();
  }
  function system(job,ms) {
    return timed(()=>new Promise((resolve,reject)=>{
      const speech=window.speechSynthesis;
      if(!speech || typeof SpeechSynthesisUtterance==='undefined') return reject(Error('tts-unavailable'));
      const u=new SpeechSynthesisUtterance(job.word);
      u.lang=job.locale;u.rate=.88;
      const voices=speech.getVoices?.() || [];
      const voice=voices.find(v=>v.lang===u.lang)||voices.find(v=>/^en\b/i.test(v.lang));
      if(voice)u.voice=voice;
      u.onstart=resolve;
      u.onerror=()=>reject(Error('tts-failed'));
      speech.resume?.();speech.speak(u);
    }),ms,job.signal);
  }
  async function run(job,systemOnly) {
    const {signal,at,word,locale,errors}=job;
    if(!systemOnly){
      // Begin the output unlock synchronously in the user gesture, overlapping I/O.
      const warming=unlock();
      const cap=budgetMs-backupMs;
      const mediaController=new AbortController();
      const cancel=()=>mediaController.abort();
      signal.addEventListener('abort',cancel,{once:true});
      let source='';
      try {
        source=await timed(async()=>{
          const mediaSignal=mediaController.signal;
          for await(const result of candidates({...job,signal:mediaSignal})){
            await warming;cancelIfStopped(mediaSignal);
            const left=cap-(clock()-at);
            if(left<=0) break;
            try{
              await playMedia({signal:mediaSignal},result,Math.min(left,800));
              cancelIfStopped(mediaSignal);
              if(result.blob) remember(word,locale,result.blob,result.source!=='cache');
              return result.source;
            }catch(e){
              cancelIfStopped(mediaSignal);
              errors.push(result.source+':'+shortError(e));
              haltOutput();
              if(e?.name==='NotAllowedError')break;
              if(result.source==='cache')memory.delete(job.key);
            }
          }
          await warming;
          return '';
        },cap,signal);
      }catch(e){errors.push('mp3:'+shortError(e))}
      finally {signal.removeEventListener('abort',cancel);cancel()}
      cancelIfStopped(signal);
      if(source){finish(job,true,source);return true}
      haltOutput();
    }
    cancelIfStopped(signal);
    const remaining=budgetMs-(clock()-at);
    try{
      if(remaining<=0) throw Error('timeout');
      await system(job,Math.min(remaining,1200));
      cancelIfStopped(signal);
      lastPronunciationActivityAt=clock();
      finish(job,true,'system');return true;
    }catch(e){
      cancelIfStopped(signal);
      errors.push('system:'+shortError(e));haltOutput();
      finish(job,false,'failed');return false;
    }
  }

  function speak(text,{auto=false,system=false,retry=false}={}) {
    const word=String(text||'').trim();
    if(!word&&!auto) showToast('请先填写英文单词');
    if(!word||!permitted(word,auto)) return Promise.resolve(false);
    changed();
    const locale=language(),key=keyOf(word,locale);
    if(active?.key===key&&!active.done&&active.system===system)return active.promise;
    stop();
    const at=clock(),controller=new AbortController();
    const job=active={id:at+'-'+(++serial),wordId:nowCard()?.item?.id||null,word,key,locale,at,auto,retry,system,
      errors:[],controller,signal:controller.signal};
    emit(job,'start',at,'pending');
    status(system?'系统备用准备中…':'加载发音…');
    job.promise=run(job,system).catch(e=>{
      if(active===job&&!job.signal.aborted){
        job.errors.push(shortError(e));
        haltOutput();finish(job,false,'failed');
      }
      return false;
    });
    return job.promise;
  }

  async function prefetch(word,{notify=false,staticOnly=false,signal=new AbortController().signal}={}) {
    const locale=language(), key=keyOf(word,locale);
    if(!normalizePronunciationWord(word))return false;
    try {
      for await(const item of candidates({word,key,locale,signal,errors:[]},staticOnly)){
        cancelIfStopped(signal);
        if(item.blob)remember(word,locale,item.blob,item.source!=='cache');
        if(notify)showToast(item.blob?'发音已准备，支持缓存时将保存':'已找到词典直连音频');
        return true;
      }
    }catch{}
    if(notify&&!signal.aborted)showToast('预取未成功，播放时将重试或使用系统备用');
    return false;
  }

  function cancelPreload() {
    prefetchJob?.abort();prefetchJob=null;
  }
  function ahead(c) {
    if(c?.session?.phase!==1 || !state.settings.autoPronounce || document.hidden)return;
    const {session:s,item}=c;
    const ids=s.currentPoolIds||s.orderedIds||s.queueIds||[];
    const pos=ids.indexOf(item.id);
    if(pos<0)return;
    const next=ids.slice(pos+1,pos+4);
    const controller=prefetchJob=new AbortController();
    setTimeout(async()=>{
      for(const id of next){
        if(controller.signal.aborted || document.hidden)break;
        const w=state.words.find(w=>w.id===id);
        if(w)await prefetch(w.word,{staticOnly:true,signal:controller.signal});
      }
    },130);
  }

  function changed() {
    const c=nowCard(),key=c?.key||'';
    if(key!==card){
      stop({invalidate:true});card=key;
      ahead(c);
    }else if(c?.blocked&&(active||lastMessage))stop();
    else if(lastMessage&&!document.getElementById('wr-audio-status')){
      status(lastMessage,!!lastStatus&&(!lastStatus.ok||lastStatus.source==='system'));
    }
  }

  function auto(word,key) {
    const c=nowCard();
    if(!c||!key.startsWith(c.kind+':'))return;
    changed();
    if(!permitted(word,true)||lastAutoSpokenKey===c.key)return;
    lastAutoSpokenKey=c.key;
    const ticket=++autoSpeakScheduleSerial;
    setTimeout(()=>{
      if(ticket===autoSpeakScheduleSerial && nowCard()?.key===c.key && permitted(word,true))speak(word,{auto:true});
    },80);
  }
  return {speak,stop,auto,unlock,prefetch,changed};
})();

function speakWord(text,options){return wrPronunciation.speak(text,options)}
function unlockAndSpeakWord(text,options){return wrPronunciation.speak(text,options)}
function stopPronunciationPlayback(options){wrPronunciation.stop(options)}
function unlockPronunciationAudio(options){return wrPronunciation.unlock(options)}
function prefetchPronunciation(word,options){return wrPronunciation.prefetch(word,options)}
function maybeAutoSpeak(word,key){wrPronunciation.auto(word,key)}
function audioCardChanged(){wrPronunciation.changed()}

function audioSummary(days){
  const rows=days.flatMap(d=>d?.audio||[]), done=rows.filter(x=>!x.cancelled);
  if(!rows.length)return '发音起播：无观测';
  const sample=a=>{
    const ms=a.filter(r=>r.ok&&Number.isFinite(r.latencyMs)).map(r=>r.latencyMs).sort((a,b)=>a-b);
    const p=q=>ms[Math.ceil(q*ms.length)-1];
    return ms.length?'P50/P90 '+p(.5)+'/'+p(.9)+' ms（'+ms.length+'）':'无成功样本';
  };
  return '发音起播 '+sample(done)+'；缓存 '+sample(done.filter(x=>x.cacheHit))+
    '；系统备用 '+done.filter(x=>x.source==='system').length+'，失败 '+done.filter(x=>!x.ok).length+
    '，中止 '+(rows.length-done.length)+'。起播为媒体回调，不含蓝牙传输。';
}
