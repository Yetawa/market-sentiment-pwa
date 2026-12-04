/* xuangu.html 离线缓存
 * 只接管 xuangu.html 这一个页面：不拦截行情接口，也不影响同站的其他页面。
 * 策略：stale-while-revalidate —— 有缓存先秒开，后台顺带更新；断网时直接用缓存。
 * 数据本身（IndexedDB 日线）本来就在手机本地，所以离线打开后选股/回测/汇总都能跑。
 */
var CACHE = 'xuangu-v1';
var TARGET = './xuangu.html';

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) { return c.add(TARGET); })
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

  e.respondWith(
    caches.match(req).then(function (hit) {
      var net = fetch(req).then(function (r) {
        if (r && r.ok) {
          var cp = r.clone();
          caches.open(CACHE).then(function (c) { c.put(req, cp); });
        }
        return r;
      }).catch(function () { return hit; });
      return hit || net;
    })
  );
});
