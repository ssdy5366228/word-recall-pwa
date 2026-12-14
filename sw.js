const version='6.2.0-beta.1',key='word-recall-pwa-'+version
const root=new URL('./',self.location.href)
const assets=['index.html','app.js','manifest.webmanifest','styles.css','icon-180.png','icon-512.png']
const path=f=>new URL(f+'?v='+version,root).href
self.addEventListener('install',event=>event.waitUntil((async()=>{
 const cache=await caches.open(key)
 const rows=await Promise.all(assets.map(async f=>{
   const res=await fetch(path(f),{cache:'reload'})
   if(!res.ok||assets.indexOf(f)<3&&!(await res.clone().text()).includes(version))throw Error('release incomplete')
   return [path(f),res]
 }))
 await Promise.all(rows.map(([url,res])=>cache.put(url,res)))
 await self.skipWaiting()
})()))
self.addEventListener('activate',event=>event.waitUntil((async()=>{
 for(const name of await caches.keys())if(name.startsWith('word-recall-pwa-')&&name!==key)await caches.delete(name)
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
 }else if(f.startsWith('audio/')){
   event.respondWith((async()=>{
     const c=await caches.open('word-recall-static-audio')
     try{const r=await fetch(req);if(r.status===200)await c.put(req,r.clone()).catch(()=>{});if(r.ok)return r;return await c.match(req)||r}
     catch{return await c.match(req)||Response.error()}
   })())
 }
})
