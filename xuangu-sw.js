/* xuangu.html 离线缓存
 * 只接管 xuangu.html 这一个页面：不拦截行情接口，也不影响同站的其他页面。
 * 策略：network-first —— 在线时优先取最新版（有 BUG 时能立刻拿到修复），
 *       4 秒超时或断网则回退缓存，保证离线仍可打开。
 * 数据本身（IndexedDB 日线）在手机本地，离线打开后选股/回测/汇总都能跑。
 */
var CACHE = 'xuangu-v2';
var TARGET = './xuangu.html';

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE)
      .then(function (c) { return c.add(new Request(TARGET, { cache: 'reload' })); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (ks) {
      return Promise.all(ks.filter(function (k) { return k !== CACHE; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var u = new URL(req.url);
  // 只管同源的 xuangu.html；qt.gtimg.cn / web.ifzq.gtimg.cn 等行情接口一律直连
  if (u.origin !== self.location.origin) return;
  if (u.pathname.split('/').pop() !== 'xuangu.html') return;

  e.respondWith(new Promise(function (resolve) {
    var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var tm = setTimeout(function () { if (ctl) ctl.abort(); }, 4000);
    var opt = ctl ? { signal: ctl.signal } : {};
    fetch(req, opt).then(function (r) {
      clearTimeout(tm);
      if (r && r.ok) {
        var cp = r.clone();
        caches.open(CACHE).then(function (c) { c.put(req, cp); });
      }
      resolve(r);
    }).catch(function () {
      clearTimeout(tm);
      caches.match(req).then(function (hit) { resolve(hit || Response.error()); });
    });
  }));
});
