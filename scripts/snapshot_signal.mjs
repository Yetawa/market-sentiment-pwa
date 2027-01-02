#!/usr/bin/env node
/**
 * 采集轮动台当日「目标持仓」快照 → data/live_signals.json
 *
 * 回测引擎源码不在仓库里（当年本地跑完把结果提交上来）。为了让回测曲线能继续往后走，
 * 这里不再重写引擎，而是直接用无头浏览器打开 rotation.html，让页面自己算一遍当日推荐，
 * 再把 STATE 里的目标权重读出来落盘。extend_backtest.py 会在调仓日按这份权重接续净值。
 *
 * 用法：node scripts/snapshot_signal.mjs
 *   - 需要 playwright（CI 里 `npm i playwright && npx playwright install chromium`）
 *   - 本地没装 chromium 时可用环境变量 PLAYWRIGHT_CHANNEL=msedge 走系统 Edge
 * 输出：data/live_signals.json  { "signals": { "YYYY-MM-DD": {w,k,defMode,bull,m244,adv,effFreq,tier,ts} } }
 * 退出码 0 = 已写入（或当天已存在且一致）；非 0 = 没拿到 STATE，保留旧文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'data', 'live_signals.json');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.css': 'text/css' };

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
      if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end('404'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
      fs.createReadStream(p).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

async function loadPlaywright() {
  try { return await import('playwright'); } catch { /* fallthrough */ }
  return await import('playwright-core');
}

async function main() {
  const srv = await serve();
  const port = srv.address().port;
  const pw = await loadPlaywright();
  const opts = { headless: true };
  if (process.env.PLAYWRIGHT_CHANNEL) opts.channel = process.env.PLAYWRIGHT_CHANNEL;
  const browser = await pw.chromium.launch(opts);
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/rotation.html`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const ok = await page.waitForFunction(() => typeof STATE !== 'undefined' && STATE && STATE.w && STATE.cal && STATE.cal.length, null, { timeout: 120000 }).then(() => true).catch(() => false);
  if (!ok) { console.error('未等到 STATE（页面加载失败或行情接口不可用）'); await browser.close(); srv.close(); process.exit(2); }
  const snap = await page.evaluate(() => ({
    date: STATE.cal[STATE.cal.length - 1],
    w: STATE.w, k: STATE.k, defMode: STATE.defMode, adv: STATE.adv, effFreq: STATE.effFreq,
    isRebal: !!(STATE.next && STATE.next.isRebal), nextDate: STATE.next ? STATE.next.date : null,
    mkt: STATE.mkt ? { m244: STATE.mkt.m244, hystDef: STATE.mkt.hystDef, date: STATE.mkt.date } : null,
    bull: typeof BULL_BOOST_ACTIVE !== 'undefined' ? !!BULL_BOOST_ACTIVE : false,
    src: typeof SRC_NOTE !== 'undefined' ? SRC_NOTE : '',
    msg: (document.getElementById('pmsg') || {}).textContent || '',
  }));
  await browser.close(); srv.close();

  const { date, w, k } = snap;
  if (!date || !w || typeof k !== 'number') { console.error('STATE 字段不完整', JSON.stringify(snap).slice(0, 300)); process.exit(2); }
  const def = snap.defMode === 'bond' || snap.defMode === 'bond_gold';
  const tier = def ? '避险' : (snap.bull ? '纯动量' : '60/40');
  const eff = {};
  for (const [c, v] of Object.entries(w)) { const x = v * k; if (x > 1e-6) eff[c] = Math.round(x * 1e6) / 1e6; }

  let doc = { signals: {} };
  if (fs.existsSync(OUT)) { try { doc = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch { /* 重建 */ } }
  doc.signals = doc.signals || {};
  doc.signals[date] = {
    w: eff, k: +k.toFixed(6), defMode: snap.defMode || 'normal', tier,
    isRebal: !!snap.isRebal, nextDate: snap.nextDate || null,
    m244: snap.mkt ? +(snap.mkt.m244 * 100).toFixed(2) : null,
    adv: snap.adv || null, effFreq: snap.effFreq || null, bull: !!snap.bull,
    src: snap.src || '', ts: new Date().toISOString(),
  };
  // 只留最近 400 天，避免无限膨胀
  const keys = Object.keys(doc.signals).sort();
  if (keys.length > 400) for (const d of keys.slice(0, keys.length - 400)) delete doc.signals[d];
  fs.writeFileSync(OUT, JSON.stringify(doc, null, 1));
  console.log(`wrote ${path.relative(ROOT, OUT)}  date=${date} tier=${tier} k=${k} w=${JSON.stringify(eff)}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
