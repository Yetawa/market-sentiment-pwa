/* 基金轮动台 Service Worker
   - 全部网络优先 + 缓存兜底：在线永远拿最新页面/数据，断网仍能看上次内容
   - 页面导航：接管 rotation.html / backtest.html / analysis.html，网络优先 + 缓存兜底
   - 行情快照 data/rotation.json 与腾讯行情接口：缓存键去掉查询串，离线可复用
   - 行情快照由 Action 定时生成（交易日 15:10 收盘后 / 周五 14:40 盘中）；未启用或过期时页面自动退回直连实时行情 */
const SHELL='rot-shell-v5', DATA='rot-data-v5';
const SHELL_FILES=['./rotation.html','./backtest.html','./analysis.html','./manifest.json','./icon-192.png'];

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

  // 页面导航：接管三个页面，网络优先 + 离线兜底
  if(req.mode==='navigate'){
    const m=url.pathname.match(/(rotation|backtest|analysis)\.html$/);
    if(!m) return;
    const key='./'+m[1]+'.html';
    e.respondWith(
      fetch(req).then(r=>{ const cp=r.clone(); caches.open(SHELL).then(c=>c.put(key,cp)); return r; })
        .catch(()=>caches.match(key))
    );
    return;
  }

  // 行情快照：网络优先 + 兜底缓存（?t= 只绕过 CDN，缓存键固定为不带查询串的地址）
  if(url.origin===location.origin && /\/data\//.test(url.pathname)){
    const key=url.origin+url.pathname;
    e.respondWith(
      fetch(req).then(r=>{ if(r&&r.ok){ const cp=r.clone(); caches.open(DATA).then(c=>c.put(key,cp)); } return r; })
        .catch(()=>caches.match(key).then(r=>r||new Response('{"bars":null}',{status:503,headers:{'Content-Type':'application/json'}})))
    );
    return;
  }

  // 其余同源资源：网络优先 + 兜底缓存（避免旧缓存影响 backtest.html 等其他页面）
  if(url.origin===location.origin){
    e.respondWith(
      fetch(req).then(r=>{ if(r&&r.ok){ const cp=r.clone(); caches.open(SHELL).then(c=>c.put(req,cp)); } return r; })
        .catch(()=>caches.match(req))
    );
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
