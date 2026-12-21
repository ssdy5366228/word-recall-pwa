const version='6.3.0-beta.2',key='word-recall-pwa-'+version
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

const checks={"index.html":"65749b5dffb30346b014b2125fde9d81ccf873cf7280efe609ee0b7d6d7f1085","app.js":"01f1090f983837504bdb18039f2d3d6489beec95a06813cefbcd7e33a1f6d3be","manifest.webmanifest":"7cf2ea3c861dbcfec6e6108ddc3c88216ca943223a478718e2cdc498379383aa","styles.css":"a18af8060f750ad07069312272aacdea0cab032638e677f625aab8b57313d171","storage.js":"2907250eeaf75a2ae304058f138a3d4bc4bd126b630a90728b38a9a07c06f135","sessions.js":"374b2a66753912defaec171080b0615b0b2123949b2355664f6ae5dd792feaba","planner.js":"51878313f35a98952699f69af4be5f32349597eb5af3f1733078fad828c7bf20","audio.js":"af20d15bdb5ab795ac619b1f3d804149c062ea00bc04442b44a955a110eeeb39","stats.js":"74906a0b084e816e5f4bfe1c7ebc672f0796ade9d2438f4f21611a7356088010","meanings.js":"789fcc03cd7d38f0a7c048bc9bcf0f6733fe6d4edb93a2caa1c1fd564a6cf01e","start.js":"523d2f69f02a931106a69bb06f327ac3d36d4dd40a9071d3ed10ecc39244791b","icon-180.png":"d37695a881eed8da3928f1474758ab358804014d87942c3985aa7920143c83d6","icon-512.png":"1ea628bc52ff1490e327715bbeb85ddabe1909faef925da13730700451f7d7ac"}

