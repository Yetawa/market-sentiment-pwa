/* 基金轮动台 Service Worker
   - 页面导航：网络优先，失败回退缓存（离线也能打开上次的页面）
   - 预生成行情 data/rotation.json：网络优先，成功留一份兜底（缓存键去掉查询串），离线也能看上次快照
   - 同源静态资源：缓存优先
   - 腾讯行情接口（跨域 GET）：网络优先，成功后留一份兜底，断网时用最后一次数据 */
const SHELL='rot-shell-v2', DATA='rot-data-v2';
const SHELL_FILES=['./rotation.html','./manifest.json','./icon-192.png'];

self.addEventListener('install', e=>{
  e.waitUntil(caches.open(SHELL).then(c=>c.addAll(SHELL_FILES).catch(()=>{})).then(()=>self.skipWaiting()));
});
self.addEventListener('activate', e=>{
  e.waitUntil(caches.keys().then(ks=>Promise.all(
    ks.filter(k=>(k.startsWith('rot-shell-')&&k!==SHELL)||(k.startsWith('rot-data-')&&k!==DATA)).map(k=>caches.delete(k))
  )).then(()=>self.clients.claim()));
});
self.addEventListener('fetch', e=>{
  const req=e.request;
  if(req.method!=='GET') return;
  const url=new URL(req.url);

  // 页面导航
  if(req.mode==='navigate'){
    if(!/rotation\.html$/.test(url.pathname)) return; // 其他页面不接管
    e.respondWith(
      fetch(req).then(r=>{ const cp=r.clone(); caches.open(SHELL).then(c=>c.put('./rotation.html',cp)); return r; })
        .catch(()=>caches.match('./rotation.html'))
    );
    return;
  }

  // 预生成行情快照：网络优先 + 兜底缓存（?t= 只是绕过 CDN，缓存键固定为不带查询串的地址）
  if(url.origin===location.origin && /\/data\//.test(url.pathname)){
    const key=url.origin+url.pathname;
    e.respondWith(
      fetch(req).then(r=>{ if(r&&r.ok){ const cp=r.clone(); caches.open(DATA).then(c=>c.put(key,cp)); } return r; })
        .catch(()=>caches.match(key).then(r=>r||new Response('{"bars":null}',{status:503,headers:{'Content-Type':'application/json'}})))
    );
    return;
  }

  // 同源资源：缓存优先
  if(url.origin===location.origin){
    e.respondWith(caches.match(req).then(c=>c||fetch(req).then(r=>{ if(r&&r.ok) { const cp=r.clone(); caches.open(SHELL).then(cc=>cc.put(req,cp)); } return r; })));
    return;
  }

  // 行情接口：网络优先 + 兜底缓存
  if(/(^|\.)gtimg\.cn$|(^|\.)finance\.qq\.com$/.test(url.hostname)){
    e.respondWith(
      fetch(req).then(r=>{ if(r&&r.ok){ const cp=r.clone(); caches.open(DATA).then(c=>c.put(req,cp)); } return r; })
        .catch(()=>caches.match(req).then(r=>r||new Response(JSON.stringify({data:null}),{status:503,headers:{'Content-Type':'application/json'}})))
    );
  }
});
