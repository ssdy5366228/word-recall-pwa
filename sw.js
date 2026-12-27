const version='6.3.0-beta.4',key='word-recall-pwa-'+version
const root=new URL('./',self.location.href)
const assets=['index.html','app.js','manifest.webmanifest','styles.css','storage.js','sessions.js','planner.js','audio.js','stats.js','meanings.js','start.js','icon-180.png','icon-512.png']
const path=f=>new URL(f+'?v='+version,root).href
self.addEventListener('install',event=>event.waitUntil((async()=>{
 const cache=await caches.open(key)
 const rows=await Promise.all(assets.map(async f=>{
   const res=await fetch(path(f),{cache:'reload'})
   if(!res.ok||assets.indexOf(f)<3&&!(await res.clone().text()).includes(version))throw Error('release incomplete')
   const digest=await crypto.subtle.digest('SHA-256',await res.clone().arrayBuffer())
   if(Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')!==checks[f])throw Error('release mismatch: '+f)
   return [path(f),res]
 }))
 await Promise.all(rows.map(([url,res])=>cache.put(url,res)))
 // Change navigation only after the complete release has passed verification.
 await self.skipWaiting()
})()))
self.addEventListener('activate',event=>event.waitUntil((async()=>{
 // Retain prior release for offline recovery; never clear other origins or audio.
 await self.clients.claim()
})()))
self.addEventListener('fetch',event=>{
 const req=event.request,url=new URL(req.url)
 if(req.method!=='GET'||!req.url.startsWith(root.href))return
 const f=url.pathname.slice(root.pathname.length)
 if(req.mode==='navigate'&&(f===''||f==='index.html')){
   event.respondWith(caches.open(key).then(c=>c.match(path('index.html'))).then(r=>r||fetch(req)))
 }else if(assets.includes(f)&&url.searchParams.get('v')===version){
   event.respondWith(caches.open(key).then(c=>c.match(path(f))).then(r=>r||fetch(req)))
 }else if(assets.includes(f)&&url.searchParams.get('v')&&url.searchParams.get('v')!==version){
   const old=url.searchParams.get('v')
   if(/^\d+\.\d+\.\d+-beta\.\d+$/.test(old))event.respondWith(caches.match(req,{cacheName:'word-recall-pwa-'+old}).then(r=>r||fetch(req)))
 }else if(f.startsWith('audio/')){
   event.respondWith((async()=>{
     const c=await caches.open('word-recall-static-audio')
     try{const r=await fetch(req);if(r.status===200)await c.put(req,r.clone()).catch(()=>{});if(r.ok)return r;return await c.match(req)||r}
     catch{return await c.match(req)||Response.error()}
   })())
 }
})

const checks={"index.html":"11d69aca0573940d857b0921e4ceddbd3b489fda092fc7c91d91ef2a5ce631f9","app.js":"81da0a55ecc7eb98ac58d17a3dde862165d9900bedbeaa588cbea9caa8c59b00","manifest.webmanifest":"c6cb78fc69361c3ae90c86e2c5a97497ca62729b1bddaba80ef9b9acd4a81011","styles.css":"f1e726e33fa2cf2ca09efe0867d2e2e1bf40928cd22150174a69c149928146dc","storage.js":"8294713c14be6a2b27c6d57e15cd75d9516bf68dbab49409ac61b90d8f3fe528","sessions.js":"cfa15ef468be9baf6d8f41c683d552a323b34eb00c7f07615e83cd06d7b76f17","planner.js":"61ef1dd393766b0fa72f055d0ce6f754987c694be3a6970543a48dffab262652","audio.js":"b7cd9175b38c940189c50534801b321cc3b8d39aafa02418ed37b9b796dda79b","stats.js":"03ee1fb2264cdc58679fb21ed8d918ef70240418b84e4dbfc4319bf7a89d0558","meanings.js":"78b3882a34e00c98b2a2add6b7c988a61f263f4abcb41c6988281a9f5fd89101","start.js":"523d2f69f02a931106a69bb06f327ac3d36d4dd40a9071d3ed10ecc39244791b","icon-180.png":"d37695a881eed8da3928f1474758ab358804014d87942c3985aa7920143c83d6","icon-512.png":"1ea628bc52ff1490e327715bbeb85ddabe1909faef925da13730700451f7d7ac"}

