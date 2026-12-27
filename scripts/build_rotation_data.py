#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
预生成轮动台行情快照：data/rotation.json

由 GitHub Action 定时运行（交易日 15:10 收盘后一次 + 周五 14:40 盘中一次；
工作流模板见 scripts/rotation-data.workflow.yml，需安装到 .github/workflows/rotation-data.yml），把 47 只标的的
320 根前复权日线一次打包，前端只发 1 个请求即可渲染；若快照缺失或过期，
页面会自动退回逐只直连腾讯接口（原逻辑保持不变）。

另外附带 2 个池外代码（extras）：000300 沪深300指数（大盘动量择时）、513100 纳指ETF（纳指定投信号）。
它们原本由页面单独直连；放进快照后，断网 / 行情接口被限流时页面也能算出择时与定投信号，
不必退回「择时关、数据待更新」。手动跑：python scripts/build_rotation_data.py

口径与 rotation.html 的 getKline() + fixSplits() 完全一致：
  - 腾讯 newfqkline / fqkline 的 qfqday，字段 [date, open, close, high, low, volume]
  - 拆分/合并跳空修正：相邻收盘比 <0.70 或 >1.42 时，把更早的 OHLC 乘以比值、成交量除以比值

用法：python scripts/build_rotation_data.py
退出码 0 = 已写入（或有更优数据无需覆盖）；非 0 = 本次抓取不完整，保留旧文件。
"""
import datetime
import gzip
import json
import os
import re
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HTML = os.path.join(ROOT, 'rotation.html')
OUT_DIR = os.path.join(ROOT, 'data')
OUT = os.path.join(OUT_DIR, 'rotation.json')
UA = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'}
BARS = 320
# 池外辅助代码：000300=沪深300指数（择时），513100=纳指ETF（定投信号）
EXTRA = ['000300', '513100']


def pool_codes():
    """从 rotation.html 读标的池，保持单一来源，不在脚本里硬编码代码表。"""
    h = open(HTML, encoding='utf-8').read()
    i = h.index('const POOL=[')
    j = h.index('];', i)
    codes = re.findall(r"\['(\d{6})'", h[i:j])
    if len(codes) < 40:
        raise SystemExit('POOL 解析异常，只拿到 %d 个代码' % len(codes))
    return codes


def sym(code):
    # 与页面 const sym=c=>/^(15|16|18)/.test(c)?'sz'+c:'sh'+c 一致
    return ('sz' if re.match(r'^(15|16|18)', code) else 'sh') + code


def fix_splits(a):
    # 与页面 fixSplits(a) 一致：就地修正拆分/合并跳空
    for i in range(len(a) - 1, 0, -1):
        prev = a[i - 1][2]
        if not prev:
            continue
        r = a[i][2] / prev
        if r < 0.70 or r > 1.42:
            for j in range(i):
                a[j][1] *= r
                a[j][2] *= r
                a[j][3] *= r
                a[j][4] *= r
                a[j][5] /= r
    return a


def fetch_one(code):
    s = sym(code)
    urls = [
        'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param=%s,day,,,%d,qfq' % (s, BARS),
        'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=%s,day,,,%d,qfq' % (s, BARS),
    ]
    last_err = ''
    for u in urls:
        for t in range(3):
            try:
                req = urllib.request.Request(u, headers=UA)
                raw = urllib.request.urlopen(req, timeout=15).read()
                j = json.loads(raw)
                node = (j.get('data') or {}).get(s) or {}
                arr = node.get('qfqday') or node.get('day')
                if not arr or len(arr) < 70:
                    raise ValueError('short %s' % (len(arr) if arr else 0))
                bars = []
                for x in arr:
                    bars.append([x[0], float(x[1]), float(x[2]), float(x[3]), float(x[4]), float(x[5])])
                fix_splits(bars)
                # 压缩体积：价格 4 位小数、成交量取整
                bars = [[b[0], round(b[1], 4), round(b[2], 4), round(b[3], 4), round(b[4], 4), int(round(b[5]))] for b in bars]
                return code, bars, ''
            except Exception as e:  # noqa: BLE001
                last_err = str(e)[:80]
                time.sleep(0.4 * (t + 1))
    return code, None, last_err


def main():
    codes = pool_codes()
    t0 = time.time()
    got, fail = {}, []
    with ThreadPoolExecutor(max_workers=4) as ex:
        for code, bars, err in ex.map(fetch_one, codes):
            if bars:
                got[code] = bars
            else:
                fail.append((code, err))
    # 池外辅助代码：抓不到不影响快照（页面会退回直连），所以单独列、不算进 fail
    extra, extra_fail = {}, []
    with ThreadPoolExecutor(max_workers=2) as ex:
        for code, bars, err in ex.map(fetch_one, EXTRA):
            if bars:
                extra[code] = bars
            else:
                extra_fail.append((code, err))
    for c, e in extra_fail:
        print('  WARN extra', c, e)
    print('fetched %d/%d in %.1fs' % (len(got), len(codes), time.time() - t0))
    for c, e in fail:
        print('  FAIL', c, e)
    if len(got) < len(codes) - 2:
        print('抓取不完整（少于 %d 只），保留旧快照' % (len(codes) - 2))
        return 1

    # 日期一致性：取出现次数最多的最后日期作为快照日期
    last_dates = {}
    for c, b in got.items():
        last_dates[b[-1][0]] = last_dates.get(b[-1][0], 0) + 1
    snap_date = max(last_dates, key=lambda d: last_dates[d])
    if last_dates[snap_date] < len(got) * 0.8:
        print('最后交易日分歧过大：', last_dates)
        return 1
    # 与旧快照比较，防止用更旧的数据覆盖
    if os.path.exists(OUT):
        try:
            old = json.load(open(OUT, encoding='utf-8'))
            if old.get('date', '') > snap_date:
                print('旧快照 %s 比本次 %s 更新，放弃覆盖' % (old.get('date'), snap_date))
                return 0
        except Exception:  # noqa: BLE001
            pass

    # 异常价校验：最后收盘相对前收的跳变（拆分已修正，正常应 <±25%）
    for c, b in got.items():
        if len(b) >= 2 and b[-2][2] > 0:
            chg = b[-1][2] / b[-2][2] - 1
            if abs(chg) > 0.25:
                print('  WARN 价格跳变 %s %s -> %s (%.1f%%)' % (c, b[-2][2], b[-1][2], chg * 100))

    out = {
        'ts': int(time.time() * 1000),
        'date': snap_date,
        'built': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'bars': got,
        'extras': extra,
    }
    s = json.dumps(out, ensure_ascii=False, separators=(',', ':'))
    os.makedirs(OUT_DIR, exist_ok=True)
    tmp = OUT + '.tmp'
    with open(tmp, 'w', encoding='utf-8', newline='\n') as f:
        f.write(s)
    os.replace(tmp, OUT)
    gz = len(gzip.compress(s.encode('utf-8'), 6))
    print('wrote %s  codes=%d  extras=%d  date=%s  raw=%.0fKB  gzip~%.0fKB' % (
        os.path.relpath(OUT, ROOT), len(got), len(extra), snap_date, len(s) / 1024, gz / 1024))
    return 0


if __name__ == '__main__':
    sys.exit(main())
