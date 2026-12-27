# market-sentiment-pwa
A股市场情绪日报 工作台 (静态页面 + 按需加载 JSON 数据)

## 基金轮动台 rotation.html

- 行情快照 `data/rotation.json`：47 只标的 + `extras`（000300 沪深300指数、513100 纳指ETF）。手动生成：`python scripts/build_rotation_data.py`
- 自动刷新：把 `scripts/rotation-data.workflow.yml` 安装为 `.github/workflows/rotation-data.yml`（交易日 15:10 收盘后 + 周五 14:40 盘中各跑一次，有变化才提交）
- 页面优先用快照；快照缺失/过期时自动逐只直连实时行情。指数与纳指信号直连失败时，用快照 extras 兜底（最长 14 天），再不行用池内 510300 近似沪深300 动量
- 回测口径：数字以 `backtest.html`（v2，截至 2026-12-24，腾讯前复权）为唯一来源；`rotation.html` 中标注「旧口径」的数字只用于参数对比，不代表当前默认策略
- 回测页已拆分为轻量页面 `backtest.html`（约 29KB）+ 按需加载的 `data/backtest.json`（日收益序列与全池日线，离线由 Service Worker 缓存）；不再把 860KB 数据内联进 HTML

## 回测稳健性诊断 analysis.html

- 轻量页面 `analysis.html` 异步读取 `data/analysis.json`，表格与图表按视口懒渲染、长表分帧写入
- 内容：分年度收益表、基准对照（沪深300 / 纳指ETF / 经典60/40，含 2017-08 起同口径对照）、参数敏感性（27 组网格 + 打分权重有效性）、滚动 3 年 TWR 与账户 IRR 分布、Walk-forward 样本外检验、成本敏感性（万1/万2/万3 × 价差 0/1/2bp）
- 分析数据由与 `backtest.html` 完全一致的 v2 引擎离线生成（逐日复现误差 < 1e-6），不是页面端另算的一套数；局限（幸存者偏差、样本内调参、执行与复权假设）已在页内披露
