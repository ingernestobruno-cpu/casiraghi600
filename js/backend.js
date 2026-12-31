/* Collegamento dell'app a Supabase.
   Offre all'app le stesse funzioni del prototipo (db.collection().onSnapshot, db.doc().set/get/delete,
   assets.upload/list/delete, downloads.save) usando il database e lo spazio file di Supabase. */
(function(){
  const CFG=window.APP_CONFIG||{};
  const configured=!!(CFG.supabaseUrl&&CFG.supabaseKey&&window.supabase);
  const B={configured,pid:null,role:null,client:null,error:null};
  window.BACKEND=B;
  if(!configured)return;

  const sb=window.supabase.createClient(CFG.supabaseUrl,CFG.supabaseKey,{
    auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true,storageKey:'casiraghi600-auth'}
  });
  B.client=sb;
  const BUCKET='files';

  /* ---------- accesso ---------- */
  async function session(){const {data}=await sb.auth.getSession();return data.session}
  async function whoami(){
    const {data,error}=await sb.rpc('whoami');if(error)throw error;
    B.pid=data&&data.pid||null;B.role=data&&data.role||null;return B.pid;
  }
  B.init=async function(){
    const s=await session();
    if(!s)return null;
    try{await whoami()}catch(e){B.error=e;return null}
    if(!B.pid&&s.user&&s.user.email){try{const {data}=await sb.rpc('claim_admin');if(data&&data.pid){B.pid=data.pid;B.role=data.role}}catch(e){}}
    return B.pid;
  };
  B.loginCode=async function(code){
    let s=await session();
    if(s&&s.user&&s.user.email){/* un amministratore che apre un link personale: entra come quella persona */}
    if(!s){const {error}=await sb.auth.signInAnonymously();if(error)throw new Error(msgOf(error));}
    const {data,error}=await sb.rpc('claim_code',{code});
    if(error)throw new Error(msgOf(error));
    if(!data||!data.pid)return false;
    B.pid=data.pid;B.role=data.role;return true;
  };
  B.loginAdmin=async function(email,password){
    await sb.auth.signOut().catch(()=>{});
    const {error}=await sb.auth.signInWithPassword({email,password});
    if(error)throw new Error(msgOf(error));
    const {data,error:e2}=await sb.rpc('claim_admin');
    if(e2)throw new Error(msgOf(e2));
    if(!data||!data.pid){await sb.auth.signOut();throw new Error((data&&data.error)||'Email non abilitata come amministratore')}
    B.pid=data.pid;B.role=data.role;return true;
  };
  B.signupAdmin=async function(email,password){
    const {data,error}=await sb.auth.signUp({email,password,options:{emailRedirectTo:location.origin+location.pathname}});
    if(error)throw new Error(msgOf(error));
    return !!(data&&data.session);
  };
  B.resetPassword=async function(email){
    const {error}=await sb.auth.resetPasswordForEmail(email,{redirectTo:location.origin+location.pathname});
    if(error)throw new Error(msgOf(error));
  };
  B.updatePassword=async function(password){
    const {error}=await sb.auth.updateUser({password});if(error)throw new Error(msgOf(error));
  };
  B.isAdminAccount=async function(){const s=await session();return !!(s&&s.user&&s.user.email)};
  B.logout=async function(){stopLive();await sb.auth.signOut().catch(()=>{});B.pid=null;B.role=null};
  B.onPasswordRecovery=function(cb){sb.auth.onAuthStateChange(ev=>{if(ev==='PASSWORD_RECOVERY')cb()})};
  B.rpc=async function(name,args){const {data,error}=await sb.rpc(name,args||{});if(error)throw new Error(msgOf(error));return data};

  function msgOf(e){
    const m=String(e&&(e.message||e.error_description||e)||'Errore');
    if(/Invalid login credentials/i.test(m))return 'Email o password non corretti.';
    if(/Email not confirmed/i.test(m))return 'Devi prima confermare l\'email: apri il messaggio che hai ricevuto e tocca il link.';
    if(/Anonymous sign-ins are disabled/i.test(m))return 'L\'accesso con link personale non è ancora attivo. Avvisa l\'amministratore.';
    if(/row-level security|permission denied|violates/i.test(m))return 'Operazione non permessa per il tuo profilo.';
    if(/Failed to fetch|NetworkError|network/i.test(m))return 'Connessione assente. Riprova quando sei online.';
    if(/rate limit/i.test(m))return 'Troppi tentativi ravvicinati. Riprova tra qualche minuto.';
    if(/already registered/i.test(m))return 'Questa email è già registrata: usa "Entra" oppure "Password dimenticata".';
    if(/Password should be/i.test(m))return 'La password deve avere almeno 8 caratteri.';
    return m;
  }

  /* ---------- dati in tempo reale ---------- */
  const cache={};          // col -> {id: data}
  const listeners={};      // col -> [ {cb, err} ]
  let channel=null,started=false,lastLoad=0,stubsTimer=null;
  const isStaffOnly=()=>B.role==='consigliere';

  function emit(col){
    const m=cache[col]||{};
    let docs=Object.entries(m).map(([id,d])=>({id,data:()=>d}));
    if(col==='readings'&&isStaffOnly()&&stubs){
      const ids=new Set(Object.keys(m));
      for(const s of stubs)if(!ids.has(s.id)){const d={...s};delete d.id;docs.push({id:s.id,data:()=>d})}
    }
    const snap={docs,metadata:{fromCache:false}};
    for(const l of listeners[col]||[]){try{l.cb(snap)}catch(e){console.error(e)}}
  }
  let stubs=null;
  async function loadStubs(){
    if(!isStaffOnly())return;
    try{const {data}=await sb.rpc('readings_status');stubs=Array.isArray(data)?data:[];emit('readings')}catch(e){}
  }
  async function loadAll(){
    const all={};let from=0;const page=1000;
    while(true){
      const {data,error}=await sb.from('docs').select('col,id,data').order('col').order('id').range(from,from+page-1);
      if(error)throw error;
      for(const r of data){(all[r.col]=all[r.col]||{})[r.id]=r.data}
      if(data.length<page)break;from+=page;
    }
    lastLoad=Date.now();
    for(const c of Object.keys(listeners)){cache[c]=all[c]||{};}
    await loadStubs();
    for(const c of Object.keys(listeners))emit(c);
  }
  function startLive(){
    if(started)return;started=true;
    loadAll().catch(e=>failAll(e));
    channel=sb.channel('docs-live').on('postgres_changes',{event:'*',schema:'public',table:'docs'},p=>{
      const n=p.new&&p.new.col?p.new:null,o=p.old&&p.old.col?p.old:null;
      if(p.eventType==='DELETE'&&o){if(cache[o.col]){delete cache[o.col][o.id];emit(o.col)}}
      else if(n){(cache[n.col]=cache[n.col]||{})[n.id]=n.data;emit(n.col)}
      if((n&&n.col==='readings')||(o&&o.col==='readings'))loadStubs();
    }).subscribe(st=>{if(st==='SUBSCRIBED'&&Date.now()-lastLoad>5000)loadAll().catch(()=>{})});
    if(isStaffOnly())stubsTimer=setInterval(loadStubs,60000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&Date.now()-lastLoad>30000)loadAll().catch(()=>{})});
    window.addEventListener('online',()=>loadAll().catch(()=>{}));
  }
  function stopLive(){if(channel){sb.removeChannel(channel);channel=null}started=false;if(stubsTimer){clearInterval(stubsTimer);stubsTimer=null}}
  function failAll(e){for(const c of Object.keys(listeners))for(const l of listeners[c])if(l.err)l.err({code:(e&&e.code)||'errore',message:e&&e.message})}

  async function setDoc(col,id,obj){
    const data=JSON.parse(JSON.stringify(obj??{}));
    const {error}=await sb.from('docs').upsert({col,id,data},{onConflict:'col,id'});
    if(error)throw new Error(msgOf(error));
    (cache[col]=cache[col]||{})[id]=data;emit(col);
  }
  async function getDoc(col,id){
    const {data,error}=await sb.from('docs').select('data').eq('col',col).eq('id',id).maybeSingle();
    if(error)throw new Error(msgOf(error));
    return {exists:!!data,data:()=>data?data.data:undefined};
  }
  async function delDoc(col,id){
    const {error}=await sb.from('docs').delete().eq('col',col).eq('id',id);
    if(error)throw new Error(msgOf(error));
    if(cache[col]){delete cache[col][id];emit(col)}
  }
  B.db={
    collection(col){return {onSnapshot(cb,err){(listeners[col]=listeners[col]||[]).push({cb,err});cache[col]=cache[col]||{};startLive();return ()=>{}}}},
    doc(path){const i=path.indexOf('/');const col=path.slice(0,i),id=path.slice(i+1);
      return {set:o=>setDoc(col,id,o),get:()=>getDoc(col,id),delete:()=>delDoc(col,id)}}
  };
  B.reload=()=>loadAll();

  /* ---------- file ---------- */
  const rid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,10);
  const extOf=t=>({'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/heic':'heic','application/pdf':'pdf','text/plain':'txt','text/csv':'csv'})[t]||'bin';
  B.assets={
    async upload(blob,opt){
      const prefix=(opt&&opt.prefix)||('u/'+(B.pid||'anon'));
      const type=blob.type||'application/octet-stream';
      const path=prefix.replace(/[^A-Za-z0-9_.~:@+\/-]/g,'_')+'/'+rid()+'.'+extOf(type);
      const {error}=await sb.storage.from(BUCKET).upload(path,blob,{contentType:type,upsert:false,cacheControl:'31536000'});
      if(error)throw new Error(msgOf(error));
      return {url:'sb:'+path,id:path,sizeBytes:blob.size};
    },
    async list(){
      const out=[];
      async function walk(prefix){
        let offset=0;
        while(true){
          const {data,error}=await sb.storage.from(BUCKET).list(prefix,{limit:1000,offset,sortBy:{column:'created_at',order:'desc'}});
          if(error)throw error;
          for(const f of data){const p=(prefix?prefix+'/':'')+f.name;
            if(!f.id)await walk(p);else out.push({id:p,url:'sb:'+p,contentType:f.metadata&&f.metadata.mimetype||'',sizeBytes:f.metadata&&f.metadata.size||0,created:f.created_at})}
          if(data.length<1000)break;offset+=1000;
        }
      }
      await walk('');
      const usage=out.reduce((n,a)=>n+(a.sizeBytes||0),0);
      return {assets:out,usage:{bytes:usage}};
    },
    async download(id){const {data,error}=await sb.storage.from(BUCKET).download(id);if(error)throw new Error(msgOf(error));return data},
    async delete(id){const {error}=await sb.storage.from(BUCKET).remove([id]);if(error)throw new Error(msgOf(error))}
  };

  /* indirizzi temporanei e protetti per vedere foto e allegati */
  const signed={};const queue=new Map();let qTimer=null;
  function want(path){
    const c=signed[path];if(c&&c.exp>Date.now())return Promise.resolve(c.url);
    if(queue.has(path))return queue.get(path).p;
    let res;const p=new Promise(r=>res=r);queue.set(path,{p,res});
    if(!qTimer)qTimer=setTimeout(flush,10);
    return p;
  }
  async function flush(){
    qTimer=null;const items=[...queue.entries()];queue.clear();
    const paths=items.map(x=>x[0]);
    try{
      const {data}=await sb.storage.from(BUCKET).createSignedUrls(paths,3600);
      const map={};for(const d of data||[])if(d.signedUrl)map[d.path]=d.signedUrl;
      for(const [p,{res}] of items){const u=map[p]||'';if(u)signed[p]={url:u,exp:Date.now()+50*60000};res(u)}
    }catch(e){for(const [,{res}] of items)res('')}
  }
  B.resolveUrl=u=>String(u||'').startsWith('sb:')?want(String(u).slice(3)):Promise.resolve(u);
  function fix(el){
    if(el.tagName==='IMG'){const s=el.getAttribute('src')||'';if(s.startsWith('sb:')){el.removeAttribute('src');el.dataset.sb=s;want(s.slice(3)).then(u=>{if(u&&el.dataset.sb===s)el.src=u})}}
    else if(el.tagName==='A'){const h=el.getAttribute('href')||'';if(h.startsWith('sb:')){el.setAttribute('href','#');el.dataset.sb=h;el.target='_blank';el.rel='noopener';want(h.slice(3)).then(u=>{if(u&&el.dataset.sb===h)el.href=u})}}
  }
  function scan(root){
    if(!root||root.nodeType!==1)return;
    if(root.matches&&root.matches('img[src^="sb:"],a[href^="sb:"]'))fix(root);
    root.querySelectorAll&&root.querySelectorAll('img[src^="sb:"],a[href^="sb:"]').forEach(fix);
  }
  new MutationObserver(ms=>{for(const m of ms){if(m.type==='attributes')fix(m.target);else m.addedNodes.forEach(scan)}})
    .observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['src','href']});
  document.addEventListener('DOMContentLoaded',()=>scan(document.body));


  /* ---------- notifiche sul telefono (web push) ---------- */
  const b64u=s=>{const p='='.repeat((4-s.length%4)%4);const b=atob((s+p).replace(/-/g,'+').replace(/_/g,'/'));return Uint8Array.from([...b].map(c=>c.charCodeAt(0)))};
  async function swReg(){if(!('serviceWorker' in navigator))return null;return await navigator.serviceWorker.ready}
  B.push={
    supported(){return 'serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window&&location.protocol==='https:'},
    permission(){return 'Notification' in window?Notification.permission:'unsupported'},
    async active(){if(!this.supported()||Notification.permission!=='granted')return false;const r=await swReg();return !!(r&&await r.pushManager.getSubscription())},
    async enable(){
      if(!this.supported())throw new Error('Questo telefono o browser non supporta le notifiche.');
      const perm=await Notification.requestPermission();
      if(perm!=='granted')throw new Error('Notifiche non autorizzate. Puoi abilitarle dalle impostazioni del telefono.');
      const r=await swReg();
      const key=await B.rpc('push_public_key');
      if(!key)throw new Error('Le notifiche non sono ancora state configurate dall\'amministratore.');
      let sub=await r.pushManager.getSubscription();
      if(!sub)sub=await r.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:b64u(key)});
      await B.rpc('save_push_sub',{sub:sub.toJSON()});return true;
    },
    async disable(){const r=await swReg();const sub=r&&await r.pushManager.getSubscription();if(sub){try{await B.rpc('delete_push_sub',{endpoint:sub.endpoint})}catch(e){}await sub.unsubscribe()}},
    async resync(){try{if(!this.supported()||Notification.permission!=='granted'||!B.pid)return;const r=await swReg();const sub=r&&await r.pushManager.getSubscription();if(sub)await B.rpc('save_push_sub',{sub:sub.toJSON()})}catch(e){}}
  };

  /* ---------- scaricare file (CSV) ---------- */
  B.downloads={async save({filename,data}){
    const blob=data instanceof Blob?data:new Blob([data],{type:/\.csv$/i.test(filename)?'text/csv;charset=utf-8':'application/octet-stream'});
    const f=new File([blob],filename,{type:blob.type});
    if(navigator.canShare&&/iPhone|iPad|Android/i.test(navigator.userAgent)&&navigator.canShare({files:[f]})){
      try{await navigator.share({files:[f],title:filename});return}catch(e){if(e&&e.name==='AbortError')return}
    }
    const u=URL.createObjectURL(blob);const a=document.createElement('a');a.href=u;a.download=filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),30000);
  }};
})();
