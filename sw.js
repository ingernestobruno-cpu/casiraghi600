/* Service worker: l'app si apre anche con rete debole e si aggiorna da sola.
   Strategia "prima la rete": ogni apertura scarica la versione più recente, la copia salvata serve solo offline. */
const CACHE='casiraghi600-v3.0.2';
const SHELL=['./','./index.html','./js/supabase.js','./js/config.js','./js/backend.js','./manifest.webmanifest','./icons/icon-192.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{
  const r=e.request;const u=new URL(r.url);
  if(r.method!=='GET'||u.origin!==location.origin)return;
  e.respondWith(fetch(r,{cache:'no-cache'}).then(res=>{
    if(res.ok){const cp=res.clone();caches.open(CACHE).then(c=>c.put(r.mode==='navigate'?'./index.html':r,cp))}
    return res;
  }).catch(()=>caches.match(r.mode==='navigate'?'./index.html':r).then(m=>m||caches.match('./index.html'))));
});
