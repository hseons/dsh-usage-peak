# 用量峰谷仪表盘（DSH Usage Dashboard）

> ✅ 已上架 [awesome-dsh-plugin 插件市场](https://awesome-dsh-plugin.com/p/hseons/dsh-usage-peak/)（分类 Usage & Billing；收录 PR [#17264](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/17264) 已合并，merge commit `439c03d`）

给 DeepSeek Harness 用的用量/花费仪表盘：一眼看清现在是不是**峰时**、今天花了多少钱、烧了多少 tokens、钱花在哪个项目，以及余额还能撑几天。支持按请求开始时刻判断峰谷，并可在面板里改价目表。

全部在本地读取 DSH 自己的会话日志，不联网、不上报。

## 效果

侧栏常驻一行：峰/谷、今日花费、tokens、距离下次切价的时间，一眼看完。

![侧栏胶囊：谷时 ¥17.10 · 170.3M tok · 13:56 后转峰](assets/sidebar-pill.webp)

## 功能

- **侧栏常驻胶囊**：`● 峰  ¥14.70 · 12.8M tok · 2:43 后转谷`，点一下打开完整面板。侧栏折叠时收成一个小圆点。默认可撑天数不足 7 天时胶囊转琥珀色，不足 3 天转红色；可在面板调整阈值。
- **峰谷状态**：当前时段、距离下次切换的倒计时、当前时段单价（缓存命中 / 全价输入 / 输出）。
- **今日概况**：花费、请求数、tokens、缓存命中率、峰时花费占比、**谷时更省**（把这些峰时用量挪到谷时能省下的钱）、**缓存省下**（缓存命中的 tokens 按未命中价计会多花的钱，近 7 天合计在悬停提示里）、余额、**余额可撑天数**（余额 ÷ 近 7 天日均花费）。
- **本月与上周**：KPI 下面一行给你三个决策数字——本月累计、月末预计（按**已完成的自然日**日均直线外推，不含今天，因此早上不会偏低、夜里不会偏高）、较上周涨跌。月中之前数据不足时预测整块不显示，而不是显示 `¥0`：没观测到不等于没花钱。
- **今日 24 小时分布**：每小时花费柱状，峰时与谷时用不同颜色，当前小时高亮；悬停或聚焦柱子可看该小时的花费、请求、tokens 与缓存命中率，键盘 `←` `→` / `Home` / `End` 浏览、`Esc` 关闭。
- **窄侧栏自适应**：侧栏变窄或窗口变小时，图表自动换行、24 根柱子收窄、每日趋势的日期标签按宽度变稀疏；价目表按模型分组、单价输入自动换行，过宽的表格可横向滚动，胶囊的 tokens 段优先省略而不挤掉倒计时。
- **花费构成**：缓存命中 / 全价输入 / 输出 三段占比，直接看出钱花在哪。
- **近 7 / 14 / 30 天趋势**：右上角切换窗口，按天堆叠柱状，缺数据的日期补零，列数恒定；可对照峰时占比判断"贵在哪天"。
- **按项目与下钻**：按会话头里的工作目录（`cwd`）聚合，倒序列出每个项目的请求数、tokens、花费与占比条；占比始终以整个窗口的已归属花费为分母，下钻单个项目时显示的是它在全窗口的份额，而不是 100%。点击项目可只看该项目的概况、24 小时、趋势和模型明细，通过顶部「全部项目」恢复。
- **会话排行 Top 10**：项目表下方的可折叠区块，按 `工作区/会话目录` 聚合窗口内的花费、tokens、请求数和末次活跃时间，点开会话可看它的模型构成；超过 10 个会话时补一行「其余 N 个会话」，排行榜合计恒等于窗口总额。身份只来自日志路径，不读消息正文。
- **可配置预警**：在面板中设置余额预警天数（默认 7）、紧张天数（默认 3）和可选每日预算。每日花费超过预算时预警，达到预算 120% 时紧张；多个告警取最高级别。配置保存在当前浏览器，侧栏与面板同步。
- **全局钱包口径**：余额、余额可撑天数和每日预算始终按所有项目计算，不会因为筛选一个低花费项目而误判余额充足。
- **按模型**：Flash / Pro 各自的请求数、tokens、花费；只有名字里带 `deepseek` 的模型才按 DeepSeek 价目归类，`gemini-2.5-flash`、`gpt-5-pro` 这类借用了 flash/pro 字样的第三方模型不会被算进 Flash/Pro，而是单列一行「其他 · 按 Flash 估算」，金额前加 `≈`，悬停可看口径说明。未识别模型较多时警告条只列前 3 个并补「等 N 个」，完整清单在悬停提示里。
- **导出 CSV**：每日数据、项目数据与会话数据都能导出（UTF-8 BOM，Excel 直接打开不乱码；单元格做了公式注入防护）。
- **价目表**：当前时段那一行高亮，方便解释账单；下方可编辑 Flash / Pro 的缓存命中、输入、输出单价（谷 / 峰），保存后所有金额与 CSV 立即按新价目重算，只存在当前浏览器，可一键恢复默认。
- **按请求开始时刻计价**：会话日志里一条回复可能跨过切价点，峰谷按第一个流式 chunk 的时间判断，而不是回复完成时间。
- **节假日与调休**：按国务院办公厅公布的安排判断——法定节假日全天谷时，调休上班的周末按工作日峰谷计算；当前覆盖 2026–2027 年，缺失年份会在面板给出提示并回落到周一至周五规则。面板直接标注当前依据（「谷时 · 节假日」/「峰时 · 调休上班」），并给出节日名；峰谷倒计时会跨过整个长假，指向下一个真正的切价点。
- **页脚**：GitHub 仓库链接（可顺手点个 Star）、当前版本号、日历覆盖年份，以及本次扫描的自述（`扫描 148 个会话 · 更新 1 · 25 ms`）；索引损坏时会用琥珀色标出。
- **增量扫描**：解析结果按文件缓存在 `~/.dsh/cache/dsh-usage-peak/index.json`，用 `mtime` + 大小判断是否变化，没变的文件不再解压。本机 148 个会话文件冷启动约 2.3 s，命中索引后约 8 ms。索引缺失、损坏或写入失败都会静默回退为全量解析，不会把数据读丢（插件升级后索引版本变旧只会重建一次，不会报「索引损坏」）；超过 35 天的旧行会被裁掉，文件本身限制在 20 MB 以内。
- **自检命令**：`npm run doctor`（或 `node index.js --doctor --json`）打印会话目录、本次解析/复用/失败/裁剪的文件数、索引大小与来源、模型分布、账本状态和节假日覆盖，用来区分「真的没花钱」和「根本没读到日志」。

设置页里的入口是「用量仪表盘」，侧栏胶囊就是同一份数据的浓缩版。

## 价格模型

单位为元 / 百万 tokens，`[谷时, 峰时]`。下表是默认价目；面板里的「自定义价目表」可以改成实际合同价，保存在当前浏览器。

| 模型 | 缓存命中 | 全价输入 | 输出 |
| --- | --- | --- | --- |
| DeepSeek Flash | 0.02 / 0.04 | 1 / 2 | 4 / 8 |
| DeepSeek Pro | 0.15 / 0.30 | 4.5 / 9 | 13.5 / 27 |

峰时 = 工作日 09:00–12:00、14:00–18:00（北京时间）；其余时间、周末与法定节假日为谷时。默认价目峰时单价是谷时的 2 倍；调休上班日（包括周末）按工作日的峰谷窗口计算。倒计时同样按日历计算，长假期间会直接指向假期结束后的第一个峰时。

节假日数据在 [`holidays.js`](holidays.js)，来源为国务院办公厅 [2026 年](https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm)、[2027 年](https://www.gov.cn/zhengce/zhengceku/202611/content_7085102.htm) 放假安排通知，并与 [holiday-cn](https://github.com/NateScarlet/holiday-cn) 交叉核对。新一年安排公布后，补一组日期并把年份加进 `CALENDAR_YEARS` 即可。

## 数据来源

- `~/.dsh/sessions/<项目 slug>/<会话 id>/session.v4.jsonl.zstd`：每条 `assistant/message` 的 `usage`（输入、缓存读取、输出）与模型，按该条回复第一个流式 chunk 的时间（请求开始）判断峰谷；项目归属取会话头里的绝对 `cwd`，没有会话头时才回落到目录 slug。
- `~/.dsh/.dshw-usage.json`：鲸鱼记账本的余额与当日花费，用作交叉校验。它由另一个工具写入，可能滞后于会话日志；当账本日期不是今天、当日花费为 0 但日志里明明有花费、或文件超过一天没更新时，面板会在余额胶囊旁标注「账本今日未更新，花费以会话日志为准」，而不是把 ¥0 当成事实。
- `~/.dsh/cache/dsh-usage-peak/index.json`：本插件自己的扫描索引，可随时删除，下次运行会自动重建。

日志是**多帧 zstd**，Node 自带的 `zlib.zstdDecompressSync` 只解第一帧，所以插件内部按 zstd magic 切帧、逐帧解压再拼接（不需要 `zstd` 命令行）。

- 数据接口支持 `?days=7|14|30` 选择统计窗口（默认 14，白名单之外的取值回落到 14）；快照按窗口与项目分别缓存 15 秒，面板上的「刷新」按钮会带 `?fresh=1` 强制重算。
- `/data` 和 `/export.csv` 均接受可选 `project` 参数（项目的精确 key，真实会话通常是绝对 `cwd`；必须 URL 编码）。不传或空字符串表示全部项目，未知 key 返回空项目数据而不是退回全量。项目列表来自全局窗口，方便切换。
- `/data` 与 `/export.csv` 还接受可选 `pricing` 参数（`flash:hitV,hitP,missV,missP,outV,outP|pro:...`，由面板自动附带）；非法参数回退默认价目并在 `warnings` 里给出 `pricing-invalid`。

导出接口为 `/plugin/dsh-usage-peak/export.csv?days=7|14|30&scope=days|projects|sessions&project=...`，带 `Content-Disposition: attachment` 与 UTF-8 BOM。页面的每日、项目和会话 CSV 都跟随当前筛选与价目；`scope=sessions` 列是 `session,workspace,session_id,project,calls,tokens,cost,first_at,last_at`，超过 10 个会话时末尾多一行 `other`（合计 + 残差）。

默认价目峰时单价恰为谷时 2 倍，所以「谷时更省」等于峰时花费的一半；自定义价目下按「峰时花费 − 同样用量按谷价计算的金额」逐项重算。它衡量的是这些峰时用量如果改在谷时发生能省多少，而不是已经省下的钱。

## 安装

```sh
dsh plugin add dsh-usage-peak
```

也可以在 DSH 插件市场搜索 `dsh-usage-peak` 安装，或直接打开[市场页](https://awesome-dsh-plugin.com/p/hseons/dsh-usage-peak/)。

装好后：

- 侧栏图标列表最上方出现用量胶囊；
- 设置 → **用量仪表盘** 打开完整面板。

## 兼容性

- DeepSeek Harness 0.2.1-rc.3 与 0.2.2-rc.5（见 `package.json` 的 `dsh.compatibility.dshReleases`）。
- Node.js >= 22.15（需要 `zlib.zstdDecompressSync`）。
- 纯 JS，无构建步骤：`client.js` 直接用 `window.__ModuleLoader__` 注册，`require('react')` 由宿主提供。
- GitHub Actions 在 Node 22 / 24 上跑 `npm run check`（语法检查 + 全部测试，含 ui-check flow 的静态守卫与面板底色的对比度守卫）与 `npm pack --dry-run`。
- 接口契约见 [`docs/data-model.md`](docs/data-model.md)：`/data` 每个字段的口径、`month` 预测的 null 规则、告警码、CSV 列与索引文件格式。
- 界面改动走真浏览器验收：`npm run uicheck` 一条命令起临时 DSH Web 并跑完 `test/ui-check/` 的六条 flow（主路径 / 旧入口 / 390×844 窄屏 / `/data` 失败态 / 浅色壁纸对比度 / 会话排行），细节见 [`test/ui-check/README.md`](test/ui-check/README.md)。
- 自定义壁纸下的可读性：面板根容器与侧栏胶囊各铺一层不透明的主题底（`data-usage-surface`），亮色或高亮壁纸下 KPI hint、账本滞后提示、余额胶囊标签的对比度都在 4.5:1 以上，不再跟着宿主把 bg 令牌改成半透明玻璃。`test/ui-check/light.json` 会把亮色壁纸与玻璃令牌一起摆好再量，并做一次「去掉底板应显著变差」的 A/B，确认是底板在兜底而不是环境巧合。
- 真浏览器验收在 CI 里也能跑：自建 macOS runner `mumu-mac-mini` 常驻在已登录的图形会话里，标签 `[self-hosted, macOS, dsh-ui-check]`，在 Actions 里手动触发 `ui-check.yml` 即可，报告作为 artifact 上传。它验的是这台机器上 web profile 所 link 的工作副本，触发前先让工作副本停在要验的 commit 上（job 首步会把两边的 commit 与脏状态打出来）。

## 已知限制

- 依赖 DSH 会话日志的**内部格式**（`session.v4.jsonl.zstd` 与 `assistant/message.data.usage`）。DSH 改格式时需要跟进；读不到数据时面板会显示为空态而不是报错。
- 未识别的模型（例如外部供应商的模型名）没有官方单价，面板按 Flash 单价估算并单列「其他」，这类金额只能当作近似值；判价只认名字里含 `deepseek` 的模型与裸别名 `flash`/`pro`，其它名字一律按未识别处理；
- 每日预算基于本机会话日志估算的北京时间「今日」总花费，不代表平台实时账单；预警配置与自定义价目只存当前浏览器，不跨设备同步。宿主功能升级后需重启 DSH，客户端重新加载后使用新界面。
- 只统计本机会话日志覆盖到的历史，鲸鱼记账本从 2026-11-02 才开始记账；账本滞后时余额可能比实际更高，面板会提示但不会替你修正。
- 项目归属依赖会话头中的 `cwd`；极少数没有会话头的旧日志会回落到 workspace slug，slug 会转义部分字节，显示名可能不如真实路径精确。

## 许可

MIT

---

## English

A usage and cost dashboard for DeepSeek Harness. It reads the local session logs (`session.v4.jsonl.zstd`) and the whale ledger, then shows:

![Sidebar pill: valley ¥17.10 · 170.3M tok · switching to peak in 13:56](assets/sidebar-pill.webp)

- a persistent sidebar pill with peak/valley state, today's spend, tokens and the countdown to the next price switch; the pill turns amber when the balance runway is under 7 days and red under 3 days;
- request-start billing: peak/valley is decided by the first stream chunk of a reply, not by its completion time;
- an editable Flash/Pro price list (cache hit, input, output, valley/peak). Saved prices apply to every figure and CSV immediately, live only in this browser, and can be reset to the defaults;
- China public holidays and makeup workdays: holidays are valley all day, makeup weekend workdays follow the weekday windows (2026–2027 calendars shipped; missing years fall back to Mon-Fri with a visible warning). The pill labels the rule in force (`Valley · holiday`, `Peak · makeup workday`), and the countdown crosses entire breaks to the next real switch;
- a footer with the GitHub repository link, the running version and the covered calendar years;
- a details page (Settings → Usage dashboard) with KPIs (including balance runway), an hourly breakdown, cost composition, a 7/14/30-day trend switch, spend by project, a per-model table, CSV export and the price list;
- hover or keyboard focus on the hourly/daily charts for that bucket's spend, requests, tokens and cache-hit rate (arrows/Home/End to browse, Esc to close), with a clamped tooltip that fits narrow panels;
- narrow sidebars and small windows: charts wrap, the 24 hourly bars compress, day labels thin out, the custom price form stacks its fields and wide tables scroll horizontally;
- a custom price parameter (`pricing=`) on `/data` and `/export.csv`; malformed values fall back to the defaults with a `pricing-invalid` warning;
- project drilldown: select a project to filter KPIs, hourly/daily charts, models and all three CSV exports; clear the filter to return to all projects;
- a collapsible top-10 session leaderboard under the project table: spend, tokens, requests and last-seen time per `workspace/session` directory, expandable into that session's model split, with an `other` residual that keeps rows + rest equal to the window total. Identity comes from the log path only — message bodies are never read;
- configurable browser-local runway thresholds (warning 7 days / critical 3 days by default) and an optional daily budget (warning above 100%, critical at 120%); settings sync between the sidebar and dashboard;
- balance runway and daily-budget alerts always use global spend, even while a project is selected;
- a "valley saving" KPI: with the default prices (peak = 2x valley) it is half of the peak spend; with custom prices it is recomputed per bucket as peak cost minus the same usage at valley prices.

Default pricing (`[valley, peak]`, CNY per million tokens): Flash cache-hit 0.02/0.04, miss 1/2, output 4/8; Pro cache-hit 0.15/0.30, miss 4.5/9, output 13.5/27. They can be edited in the panel; custom prices stay in this browser. Peak hours are 09:00–12:00 and 14:00–18:00 Beijing time on weekdays; everything else is valley.

Everything stays local — no network calls, no telemetry. Multi-frame zstd logs are decoded frame by frame with Node's built-in `zlib`, so no `zstd` binary is required.
