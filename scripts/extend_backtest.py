#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把回测曲线往后接：data/backtest.json + data/trades.json 续算到最新交易日

背景：v5 回测引擎源码不在仓库里（当年本地跑完只提交了结果）。本脚本不重写引擎，只做「接续」：
  1) 历史（2016-01-04 ~ 上一个已算到的交易日）原封不动，曲线、回撤、夏普的历史部分与原来逐日一致；
  2) 新增的交易日，按「当前持仓权重随价格漂移」逐日累乘净值；
  3) 到了调仓日（rotation.html 算出的 isRebal=true 那天，由 snapshot_signal.mjs 落盘到
     data/live_signals.json），把目标权重换成轮动台当天的推荐权重，扣双边万1佣金（最低 0.2 元/笔），
     并补一条与历史同结构的成交记录。

输入：data/backtest.json  data/trades.json  data/rotation.json（含最新日线的行情快照）  data/live_signals.json
输出：覆盖写回 data/backtest.json / data/trades.json（无新交易日则不动）
用法：python scripts/extend_backtest.py [--dry-run]
退出码 0 = 已是最新（或写入成功）；1 = 数据异常，保留原文件。
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
P_BT = os.path.join(ROOT, 'data', 'backtest.json')
P_TR = os.path.join(ROOT, 'data', 'trades.json')
P_ROT = os.path.join(ROOT, 'data', 'rotation.json')
P_SIG = os.path.join(ROOT, 'data', 'live_signals.json')
BENCH = '000300'
FEE_RATE = 1e-4
FEE_MIN = 0.2


def load(p, default=None):
    if not os.path.exists(p):
        return default
    with open(p, encoding='utf-8') as f:
        return json.load(f)


def dump(p, obj):
    tmp = p + '.tmp'
    with open(tmp, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(obj, f, ensure_ascii=False, separators=(',', ':'))
    os.replace(tmp, p)


def main():
    dry = '--dry-run' in sys.argv
    bt = load(P_BT)
    tr = load(P_TR)
    rot = load(P_ROT)
    sig = load(P_SIG, {'signals': {}}) or {'signals': {}}
    if not bt or not tr or not rot:
        print('缺少 backtest/trades/rotation 数据')
        return 1

    D = bt['D']
    dates = D['dates']
    PX = bt['PX']
    last = dates[-1]

    # ---- 最新行情：rotation.json 的 bars（47 只）+ extras（000300 / 513100）----
    px = {}
    for c, arr in list(rot.get('bars', {}).items()) + list(rot.get('extras', {}).items()):
        px[c] = {b[0]: b[2] for b in arr if b[2]}
    ref = rot.get('extras', {}).get(BENCH) or rot.get('bars', {}).get('510300') or []
    new_dates = sorted({b[0] for b in ref if b[0] > last})
    if not new_dates:
        print('已是最新：backtest 截止 %s，没有更新的交易日' % last)
        return 0

    # ---- 当前有效权重：最后一笔带成交的记录 → 漂移到 last ----
    W, d0 = {}, None
    for t in reversed(tr['trades']):
        if t.get('legs'):
            W = {l['c']: l['w1'] for l in t['legs'] if l['w1'] > 0}
            d0 = t['d']
            break
    if not W:
        print('trades.json 里找不到持仓记录')
        return 1
    idx = {d: i for i, d in enumerate(dates)}
    cur = dict(W)
    for i in range(idx[d0] + 1, len(dates)):
        for c in list(cur):
            p0, p1 = PX.get(c, [None] * len(dates))[i - 1], PX.get(c, [None] * len(dates))[i]
            if p0 and p1:
                cur[c] *= p1 / p0
    s = sum(cur.values())
    cur = {c: v / s for c, v in cur.items()}

    V = float(D['meta']['final'])
    r_new, b_new, t_new = [], [], []
    prev = last
    signals = sig.get('signals', {})
    for d in new_dates:
        # 1) 当日收益（旧持仓、收盘到收盘）
        r = 0.0
        for c, w in cur.items():
            a, b2 = px.get(c, {}).get(prev), px.get(c, {}).get(d)
            if a and b2:
                r += w * (b2 / a - 1)
        V *= (1 + r)
        for c in list(cur):
            a, b2 = px.get(c, {}).get(prev), px.get(c, {}).get(d)
            if a and b2:
                cur[c] *= b2 / a
        s = sum(cur.values())
        cur = {c: v / s for c, v in cur.items()}
        r_new.append(round(r, 7))

        # 2) 基准（沪深300）
        ba, bb = px.get(BENCH, {}).get(prev), px.get(BENCH, {}).get(d)
        b_new.append(round(bb / ba - 1, 7) if ba and bb else 0.0)

        # 3) 调仓日：按轮动台当天的推荐权重换仓
        g = signals.get(d)
        if g and g.get('isRebal') and g.get('w'):
            tgt = {c: float(w) for c, w in g['w'].items() if float(w) > 1e-6}
            turn = sum(abs(tgt.get(c, 0) - cur.get(c, 0)) for c in set(tgt) | set(cur))
            fee = 0.0
            legs = []
            if turn > 1e-6:
                V_pre = V
                for c in sorted(set(tgt) | set(cur)):
                    dw = tgt.get(c, 0) - cur.get(c, 0)
                    if abs(dw) < 1e-6:
                        continue
                    p = px.get(c, {}).get(d) or 0
                    amt = abs(dw) * V_pre
                    fee += max(FEE_MIN, amt * FEE_RATE)
                    legs.append({'c': c, 'side': '买入' if dw > 0 else '卖出', 'dw': round(dw, 4),
                                 'amt': round(amt, 2), 'px': p,
                                 'sh': int(round(amt / p / 100)) * 100 if p else 0,
                                 'w0': round(cur.get(c, 0), 4), 'w1': round(tgt.get(c, 0), 4),
                                 'buyD': '', 'buyPx': None, 'ret': None, 'hold': None})
                V -= fee
                cur = tgt
            t_new.append({'d': d, 'reason': ('大盘<0 · 持债避险' if g.get('defMode') in ('bond', 'bond_gold') else '常规调仓'),
                          'tier': g.get('tier') or '', 'm244': g.get('m244'), 'k': g.get('k'), 'pv': None,
                          'turn': round(turn, 4), 'fee': round(fee, 2), 'nav': round(V, 4), 'legs': legs})
        prev = d

    if dry:
        print('[dry-run] 新增 %d 个交易日 %s ~ %s，期末净值 %.4f（原 %.4f），新增调仓记录 %d 条' % (
            len(new_dates), new_dates[0], new_dates[-1], V, D['meta']['final'], len(t_new)))
        return 0

    D['dates'] = dates + new_dates
    D['r'] = D['r'] + r_new
    D['b'] = D['b'] + b_new
    D['meta']['end'] = new_dates[-1]
    D['meta']['n'] = len(D['dates'])
    D['meta']['final'] = V
    D['meta']['extendedBy'] = 'scripts/extend_backtest.py（调仓日权重来自轮动台当日推荐）'

    T = tr['trades'] + t_new
    tr['trades'] = T
    tr['meta']['end'] = new_dates[-1]
    tr['meta']['n'] = len(D['dates'])
    tr['meta']['trades'] = len(T)
    tr['meta']['legs'] = sum(len(x.get('legs') or []) for x in T)

    dump(P_BT, bt)
    dump(P_TR, tr)

    # 页面文案里写死的区间截止日（口径说明 / 链接标签）跟着走；年化·回撤·夏普等数字仍为原引擎评估值
    for name in ('rotation.html', 'backtest.html'):
        p = os.path.join(ROOT, name)
        if os.path.exists(p):
            h = open(p, encoding='utf-8').read()
            if last in h:
                open(p, 'w', encoding='utf-8', newline='\n').write(h.replace(last, new_dates[-1]))
    print('extended backtest/trades → %s  (+%d 交易日, 期末 %.4f, 新调仓 %d 条)' % (
        new_dates[-1], len(new_dates), V, len(t_new)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
