# Changelog

## 未发布

- `npm run catalog:check` 不再只吐一句「目录落后」：新增 `scripts/catalog-verdict.mjs` 纯判定，把落后分成 `not-yet-probed`（上游最后一次成功 probe 早于本版本发布 → 等下一次 02:23 UTC 日调度）、`probe-missed`（发版后上游已成功跑过 probe 仍是旧版本 → 去 upstream `build-site.yml` 看 probe 对本包报错）、`unknown-probe`（GitHub API 拿不到调度时间 → 明说无法判断，不假装在等）三种，并打印 npm 发布时间与上游最后一次成功 probe 的时间。退出码契约不变：0/1/2。
- 新增 `DSH_PROBE_TIMEOUT_MS`（默认 15 s）与 `DSH_PROBE_RUNS_URL`：调度时间是辅助信息，查不到只降低结论精度，不影响退出码，也不会让脚本多挂 10 分钟。
- 抓取超时（退出 2）时直接打印可复制的 `DSH_CATALOG_TIMEOUT_MS=<3×> npm run catalog:check`。
- 新增 `test/catalog-verdict.test.js`（8 条）与 `test/catalog-check-cli.test.js`（4 条，起本地 HTTP 服务真跑脚本，覆盖同步 / 未 probe / 已 probe 仍落后 / runs 卡死 / 超时提示 / 目录缺条目 / 目录缺 version / 404）。测试 81 → 92。

## 1.8.0

- 修复浅色自定义壁纸下的对比度：beauticode 之类的插件会把 body 上的 `--dsw-alias-bg-*` 令牌整片改写成半透明玻璃（亮色 tone 时是 `rgba(255,255,255,.28)`），浅色壁纸透上来以后，KPI hint（`余额 ¥18.91 · 日均 ¥8.61`）、账本滞后提示、余额胶囊上的「余额」标签基本看不见。现在面板根容器与侧栏胶囊各带 `data-usage-surface`，由 `installSurfaceStyle()` 注入一段**只作用于本插件**的令牌覆盖：亮色铺 `neutral-bluish-00/55` 实底并把 tertiary 提到 secondary（白底上 tertiary 只有约 3.8:1），暗色铺 `950/875/850`，全部带 literal fallback，宿主没有静态色板时仍是实底。没有动全局配色，宿主自己的玻璃卡片照旧。
- 侧栏胶囊的底色从「报警时 tint、否则 transparent」改为「报警时 `color-mix(walletTone 14%, layer1)`、否则 `layer1`」：侧栏行本身是玻璃，透明胶囊等于让标签直接压在壁纸上。
- 新增第五条 UI 验收 flow `test/ui-check/light.json`：注入忠实复刻 beauticode light tone 的玻璃令牌 + 亮色渐层壁纸，然后量面板底是否不透明、KPI hint / 余额胶囊 / 页脚扫描行的对比度是否 ≥ 4.5:1、侧栏胶囊是否实心，并做一次「临时移除 `data-usage-surface` 后同一段文字必须更差」的 A/B——避免把 fixture 的巧合当成修复。颜色解析同时支持 `color-mix()` 序列化出的 `color(srgb …)`。
- 新增 `test/surface-contrast.test.js`（5 条）：令牌块内不许出现 `rgba()`/`transparent`、静态色板引用必须带 literal fallback、暗色覆盖排在亮色默认之后（同特异性下才生效）、`installSurfaceStyle` 只插一个 style 且能被 disposer 摘掉、面板根/胶囊/`ctx.effect` 都挂着属性，以及 light flow 保留 4.5 与 A/B 的牙齿。
- 测试 64 → 81：新增 5 条对比度测试（`test/surface-contrast.test.js`）、8 条会话/索引测试与 1 条客户端断言。
- 新增「会话排行 Top 10」：项目表下方的可折叠区块，按 `工作区目录/会话目录` 聚合窗口内的花费、tokens、请求数与末次活跃时间，展开后点会话可看它的模型构成（`flash`/`pro`/`other`，估算值带 `≈`）。身份只来自日志路径，从不读消息正文。
- `/data` 新增 `sessions: { count, total, otherCost, otherCalls, otherTokens, rows }`：`rows` 是花费降序前 10，`otherCost` 是第 11 名及以后的合计，用带符号残差 `total − shown` 计算，因此「排行 + 其余」恒等于窗口总额，不留黑洞。没有会话身份的旧 turn 归到一行 `key: ""` 的未知会话，不丢金额。
- 索引结构升级：`INDEX_VERSION` 2 → 3，会话身份存在**文件条目**上（`session` 字段），不是给每行加字段——一个日志文件只属于一个会话，按行复制会让索引体积翻倍。旧索引现在判为 `stale`（正常重建一次，本机 2.3 s）而不是 `corrupt`，升级后不会再弹一次「索引损坏，本次回退为全量解析」的假告警。
- 新增 `session-unreadable` 告警：会话文件读不出来（权限/IO 抖动）时列出数量，告诉用户这部分花费没算进去，而不是让数字静默偏小。
- 新增 `scope=sessions` CSV 导出（`session,workspace,session_id,project,calls,tokens,cost,first_at,last_at`），超过 10 个会话时末尾追加 `other` 行；面板会话区块右上角直接给下载入口，跟随当前窗口、项目筛选与自定义价目。
- 修掉一个真回归：`collectTurns` 里新增的 `const session = sessionIdentity(...)` 与循环变量 `session` 同名，触发 TDZ，整段 `try` 被 catch 吞掉、每个文件都记一次 `failed`、面板显示 ¥0。现在改名 `identity`，并由新增的索引/会话测试守住。
- 会话/索引测试共 8 条：单会话（含索引回读身份）、空会话、损坏文件（截断帧 + 权限拒绝）、v2 索引判 stale 后重建、Top 10 与残差对账、会话 CSV 与项目过滤。
- 新增第六条 UI 验收 flow `test/ui-check/sessions.json`：断言排行默认收起且只有「花费最高」摘要、展开后行数 ≤ 10 且金额单调不增、点行展开模型构成后再点收起、`/data` 里 `rows + otherCost == sessions.total == 项目合计`（容差 0.01）、会话 key 是「工作区/会话」形状且 id 只由目录名/uuid 构成。`run.mjs` 与 `test/ui-check-flow.test.js` 的流程名单同步登记。

## 1.7.3

- UI 验收从「手工起服务 + 手工改源码造失败态」变成一条命令：`npm run uicheck`（`test/ui-check/run.mjs`）自己起一个 `--port 0` 的临时 DSH Web、从启动日志取端口与 root token、用 token 换会话 cookie 自检 `/data`，再逐条跑完四条 flow，最后关掉这个实例并打印汇总。之前必须先在 59312 上常驻一个实例并手工登录，端口一换就得回去改四份 json。
- `ui-check` 侧新增两个能力（`~/code/project-checks/ui-check`）：`--base-url` / `--bootstrap` 覆盖 baseUrl 与登录首跳，`blockUrls` 用 CDP `Network.setBlockedURLs` 在浏览器层拦截请求。失败态由此不再需要往 `index.js` 里注入 401 再还原：`failure.json` 直接拦掉 `/plugin/dsh-usage-peak/data*`，客户端 `fetch` reject，发布代码里不留 test hook。
- 修掉两条每次换端口都会踩到的环境遮挡：DSH Web 的通知权限弹窗会让 ego 停机要求人工接管，四条 flow 现在都在 CDP 层预先 `denied`；`dsh-startup-screen` 的启动动画会盖住面板，flow 用 `initScripts` 在页面脚本运行前写入「已看过」标记。
- 新增 `test/ui-check-flow.test.js`：CI 跑不了真浏览器，但 flow 配置写坏可以在这里失败——四条 flow 是否齐备、权限是否预先拒绝、启动动画是否屏蔽、失败态的 `blockUrls` 是否被 `ignoreUrls` 盖住、`run.mjs` 语法与流程名单。
- 新增 `.github/workflows/ui-check.yml`（手动触发，`[self-hosted, macOS, dsh-ui-check]` 标签跑真浏览器并上传报告）；`ci.yml` 不变。
- `test/ui-check/README.md` 重写为单命令跑法，删掉「注入 401 再还原」的整节流程。
- 测试 59 → 64。

## 1.7.2

- 修复价目输入的屏幕阅读器标签读成原始字典 key：`aria-label` 直接拼了 `pricing.cache` 这类内部键，读屏会念「DeepSeek Flash pricing.cache 谷」。现在与可见标签走同一次 `t()` 查表，读出来是「DeepSeek Flash 缓存命中 谷」。源码断言同步收紧：价目输入必须用 `fieldText(field)`，出现 `fields.find(...)` 拼标签直接测试失败。
- 修复 390 宽下「用量仪表盘」标题被挤成两行（h2 高 44px）：标题容器从 `flex: 1` 改为 `flex: 1 1 240px` 并加 `minWidth: 0`，标题 `white-space: nowrap`，窄屏时控件换行而不是把标题压成竖排。
- 新增 `test/ui-check/` 四条真浏览器验收集（主路径 / 旧入口 / 390×844 窄屏 / `/data` 401 失败态）与跑法说明，报告留在 `ui-check-report/`（已 gitignore）。本轮四 flow 全 PASS。
- 测试 58 → 59（`test/client.test.js` 增加价目标签可读性断言）。

## 1.7.1

- 新增「本月累计 / 月末预计 / 较上周」一行：KPI 之下、图表之上，一次回答「这个月花到哪了」。月末预计按**完整自然日**的日均直线外推，`doneDays = 今天几号 - 1`，今天永远不计入（否则早上偏低、夜里偏高）。
- 月累计不跟着 7/14/30 天窗口走：7 天窗口在月末只覆盖到 24 号以后，读窗口会漏掉大半个月。现在单次遍历同时累加当月与上一周，窗口之外的 turn 也计入这两项。
- 「没观测到」不再等于「花了 0」：`month.avgPerDay` 与 `month.forecast` 在没有完整日流量时为 `null`，面板隐藏预测而不是显示 `¥0.00`。
- `weekCompare` 给出本周与上一周（今天 −13 至 −7 天）的花费、请求数与涨跌比例；上周为 0 时 `deltaPercent` 为 `null`，不编造百分比。项目下钻时两项都跟着项目过滤。
- 内部重构：把定价抽成 `pricedTurn()` / `applyPriced()`，聚合循环对每个 turn 只定价一次（原来月累计与同比各扫一遍），`addTurn()` 保持原签名。
- 新增 `.github/workflows/ci.yml`（Node 22 / 24 跑 `npm run check` 与 `npm pack --dry-run`）与 `docs/data-model.md`（`/data` 字段契约、`month` 的 null 规则、告警码、CSV 列、索引文件格式）。
- 测试 55 → 58：月累计跨窗口、1 号无预测、空月份不编造 0 元预测、周同比（含无基线、含项目过滤）。

## 1.7.0

- 冷启动不再每次重解 148 个会话文件：解析结果按文件持久化到 `~/.dsh/cache/dsh-usage-peak/index.json`（key 为绝对路径，值为 `mtime`/大小/项目/紧凑行数组），命中后用 `mtime` + 大小判断复用。本机实测 2,277 ms → 8 ms，`/data` 冷请求从 2.2 s 降到 44 ms。索引缺失、损坏、写入失败一律回退全量解析（索引坏了最多慢一次，不会少算钱）；超过 35 天的旧行自动裁剪，索引文件上限 20 MB，超限时按最久未写入的顺序淘汰。
- 面板页脚新增扫描自述：`扫描 148 个会话 · 更新 1 · 25 ms`，索引损坏时标为琥珀色；悬停可看索引文件路径。
- `/data` 新增 `scan` 字段（files/parsed/reused/failed/pruned/dropped/ms/index/wrote），把「这次到底读了多少」变成可核对的数据。
- 新增 `npm run doctor` / `npm run doctor:json` / `node index.js --doctor [--json]`：输出会话根目录、解析/复用/失败/裁剪计数、索引大小与来源、模型分布、账本状态、节假日覆盖。用来区分「今天真的没花钱」和「日志根本没读到」。
- 空态不再假装成 ¥0：没有任何会话文件时返回 `no-sessions` 警告；索引损坏时返回 `index-corrupt` 警告。
- 账本滞后可见：鲸鱼记账本由另一个工具写入，可能停在昨天或当日花费 0。现在 `ledger` 带 `stale` 与 `staleReason`（`date-mismatch` / `zero-today` / `stale-file`），面板在余额旁给出「账本今日未更新，花费以会话日志为准」，不再把滞后的 ¥0 当成事实。本机当前就是这个状态（日志今日 ¥4.97，账本 todayUsage=0）。
- 新增「缓存省下」KPI：缓存命中的 tokens 若按未命中价计会多花的钱，近 7 天合计放在悬停提示里；`/data` 的 `today`/`week` 与 CSV 的 `cache_saved` 列同步输出。
- 测试 49 → 55 条：索引复用/只重解变化文件/索引损坏回退/按传入 `now` 裁剪旧行/任意价目下的缓存节省/空态原因/账本三种滞后原因。

## 1.6.7

- 修复 1.6.6 漏掉的一半：`priceFor` 原先只凭子串判价，`gemini-2.5-flash`、`gpt-5-pro` 这类第三方模型只要名字里带 flash/pro 就会命中 DeepSeek 价目，继续冒充 Flash/Pro 行。现在只有名字含 `deepseek` 的才按子串匹配（覆盖 `deepseek-v4-pro`、`DeepSeek-V4.1-Flash` 这类版本化命名），其余模型必须与别名完全相等（`flash`、`pro`）才命中，否则一律归入「其他」。
- 修复未识别模型变多时警告条撑破卡片：文案原先拼接全部模型名，12 个第三方模型就能拼出 252 字符的一行。现在只列前 3 个并补「等 N 个」，完整清单放在悬停提示里，长名字也允许换行。
- 测试补充第三方 `flash`/`pro` 命名不继承 DeepSeek 价目、DeepSeek 自家版本化命名仍正确命中、裸别名仍可用的回归断言（49 条全绿）。

## 1.6.6

- 修复未识别模型被静默并入 Flash：`priceFor` 在没有命中任何价目时原先兜底返回 Flash 价目，第三方模型（如 `gpt-6.1-sol`，本机近 30 天有 261 条）的请求因此在「按模型」表里算进 Flash 行，金额口径不可见。现在返回独立 `other` 分组，模型表单列「其他 · 按 Flash 估算」、金额前加 `≈`，悬停提示估算口径，警告条同步改为「已单列在『其他』」。
- 未识别模型的费用仍按 Flash 单价估算并计入总额，避免升级后今日花费突然掉一块；只是不再冒充 Flash。
- `addTurn` 返回 `unknown` 标记，`aggregateTurns` 用它判断未知模型（不再靠 `/flash|pro/` 正则猜，跟价目匹配走同一套逻辑）；窗口内没有未知流量时不生成空的「其他」行。
- 兼容性声明跟上当前宿主：`dsh.compatibility.dshReleases` 增加 `0.2.2-rc.5`（实测日志格式 `session.v4.jsonl.zstd`、`assistant/message.data.usage` 字段未变，49 条测试全绿），README 同步。
- 测试覆盖未知模型独立分组、不计入 Flash、估算金额仍入总额、无未知流量时不产生幻影行。

## 1.6.5

- 修复项目下钻时「占比」失真：此前筛选单个项目后项目表只剩一行，且该行按筛选后的切片计算，占比永远显示 100%；现在 `share` 始终以整个窗口的已归属花费为分母，下钻时显示该项目在全窗口的真实份额。
- `aggregateTurns` 新增 `attributedCost` 字段与内部 `shareBase` 选项；`/data` 的项目筛选路径（先过滤 turns 再聚合）同步使用全窗口分母，未筛与筛选两条路径口径一致。
- 测试补充下钻份额断言（直接聚合与快照两条路径），共 49 条。

## 1.6.4

- 修复长假后的峰谷倒计时：`nextSwitch` 的搜索范围从 9 天扩到 32 天。春节这类 9 天连休结束前（如 2026-02-14 18:00、2027-02-04 18:00）原先会走出搜索窗口、退化成「1 小时后转谷」；现在正确指向 2026-02-24 09:00 与 2027-02-14 09:00（后者是调休上班的周日）。
- 面板标注当前计价依据：法定节假日显示「谷时 · 节假日」，调休上班日显示「峰时 · 调休上班」，胶囊 tooltip 与面板旁注给出节日名和具体规则。
- `/data` 的 `now` 增加 `holiday` 与 `makeup` 字段，客户端据此渲染状态文案。
- 测试补长假边界、`holidayAt`、快照字段与面板文案，45 条增至 49 条。

## 1.6.3

- README 的市场说明从「已收录（PR #17264）」改为「已上架」：直接链接市场页 `https://awesome-dsh-plugin.com/p/hseons/dsh-usage-peak/`，标注分类 Usage & Billing 与合并 commit `439c03d`；安装一节补市场页入口。

## 1.6.2

- README 顶部加一行市场收录说明：已收录进 awesome-dsh-plugin（PR #17264），并直接指向目录仓库与合并记录。

## 1.6.1

- 仓库迁移到新账号 `hseons`：面板页脚、导出链接、`REPO_URL` 与 npm 包的 repository / homepage / bugs 全部改指 `https://github.com/hseons/dsh-usage-peak`，旧 `hhse` 地址已失效。

## 1.6.0

- 图表新增自定义详情浮层：悬停或聚焦小时图 / 每日趋势，显示该时段的花费、请求、tokens、缓存命中率与峰谷；浮层按列居中并 clamp 在图表内，窄侧栏也不溢出，原生 title 双提示已移除。
- 图表支持键盘浏览：Tab 聚焦后 `←` `→` 循环、`Home` / `End` 跳首尾、`Esc` 关闭；浮层内容通过 `aria-live` 播报，聚焦时有可见描边。
- 小时数据补充 tokens 与命中率：host 的小时桶新增 input/cache/output tokens，`hoursOf` 输出 `tokens` 与 `hitRate`，用于浮层明细。
- 窄侧栏适配：图表从固定两列改为 flex 换行，24 根柱子收窄到 minWidth 3；每日趋势按可用宽度进入 dense 模式（隐藏柱顶金额、日期标签稀疏）；KPI 网格改为 `minmax(min(100%, 140px), 1fr)`。
- 自定义价目表改为每个模型一组、字段自动换行（缓存命中 / 输入 / 输出各自谷峰两输入），窄宽度下不再横向溢出；价目表与模型表加横向滚动容器，价目表当前时段用加粗和底色标记。
- 侧栏胶囊的 tokens 段改为可收缩省略，窄侧栏下优先保住倒计时。
- 新增 `tipAnchor` 与小时 tokens/命中率测试，测试从 43 条增至 45 条。

## 1.5.0

- 峰谷改为按请求开始时刻判断：取每条 `assistant/message` 第一个流式 chunk 的时间，而不是回复完成时间，跨切价点的回复不再整条算到错误的时段。
- 新增自定义价目表：面板里可编辑 Flash / Pro 的缓存命中、输入、输出单价（谷 / 峰），保存后所有金额与 CSV 立即重算；只存当前浏览器，可一键恢复默认。
- `/data` 与 `/export.csv` 新增 `pricing` 参数；服务端校验长度、模型集合与价格范围，非法值回退默认价目并返回 `pricing-invalid` 警告。快照缓存按价目隔离。
- 「谷时更省」改为逐条累计峰时花费与同样用量按谷价计算的差额，自定义价目下仍然准确；默认价目下仍等于峰时花费的一半。
- 新增请求开始时间、价目规范化/编码/解析、自定义价目聚合、快照缓存隔离与 HTTP 参数测试（从 34 条增至 43 条）。

## 1.4.1

- 修复侧栏余额/预算预警激活后，峰谷倒计时被警告文案替换、看不到「还有多久转峰/转谷」的问题：现在倒计时始终保留，前面加 `⚠` 并在 tooltip 中补充预警原因。

## 1.4.0

- 新增项目下钻：点击项目筛选概况、小时/每日趋势、模型明细，顶部可切换或恢复全部项目；项目占比增加条形提示。
- `/data` 和 `/export.csv` 新增精确 `project` 参数；快照缓存按窗口与项目隔离，CSV 跟随筛选，未知项目返回空态。
- 新增浏览器本地预警设置：余额预警天数、紧张天数和可选每日预算；保存后侧栏与面板同步，存储不可用时在当前页面继续工作。
- 每日预算超过 100% 预警、达到 120% 紧张；余额和预算告警取最高等级。全局余额、余额可撑与每日预算不受项目筛选影响。
- 修复主题变量拼接透明度的无效 CSS，改用主题友好的混色。
- 新增项目筛选、缓存隔离、HTTP/CSV 和客户端预警逻辑测试。

## 1.3.1

- 修复余额充足时头部胶囊仍显示「余额仅够 X 天」的文案：改为「可撑 X 天」，只有低于 7 天警戒线才显示「余额仅够」。

## 1.3.0

- 新增「按项目」统计：从会话头读取绝对 `cwd`，按项目聚合窗口内的请求、tokens、花费与占比；没有会话头时回落到 workspace slug 解码。
- 新增「余额可撑」：余额 ÷ 近 7 天日均花费；侧栏胶囊 <7 天转琥珀、<3 天转红，详情页新增 KPI 与余额胶囊提示。
- 新增 CSV 导出：`/plugin/dsh-usage-peak/export.csv?days=&scope=days|projects`，UTF-8 BOM + 公式注入防护；页面提供「导出 CSV」与「项目 CSV」。
- 补齐 README 里承诺、界面却缺失的「按模型」表（Flash / Pro 请求数、tokens、花费）。
- 节假日日历新增 2027 年（国务院办公厅 2027 年通知，与 holiday-cn 交叉核对）；覆盖 2026–2027。
- 聚合时先按统计窗口过滤，窗口外请求不再影响项目占比或未识别模型提示。
- 新增纯函数 `parseSessionMeta` / `projectInfo` / `walletSummary` / `buildCsv`，测试从 14 条增至 21 条。

## 1.2.0

- 峰谷判断接入中国大陆节假日/调休日历：法定节假日全天谷时，调休上班日（含周末）按工作日峰谷计算。
- 新增 `holidays.js`（2026 年国务院办公厅安排，与 holiday-cn 交叉核对）；缺失年份回落到周一至周五，并在面板给出 `calendar-missing` 提示。
- 趋势图 tooltip 标注节假日名称。
- 面板新增页脚：GitHub 仓库超链接（引导 Star）、当前版本号、日历覆盖年份。
- 快照新增 `version` / `repo` / `calendar` 字段，版本号由 `package.json` 单一来源读取。

## 1.1.0

- 新增 7 / 14 / 30 天统计窗口切换，接口支持 `?days=`（白名单校验，快照按窗口分别缓存）。
- 趋势图改为连续日期窗口，没有请求的日期补零，列数不再随数据缺失缩水。
- 新增「谷时更省」指标：峰时单价为谷时 2 倍，展示峰时用量改到谷时能省下的金额（今日 + 近 7 天）。
- 修复近 7 天卡片把 tokens 当金额显示（「平均每次 ¥102485.00」），改为日均花费 + 平均每次 tokens。
- 英文界面本地化补齐：图表 tooltip、命中价说明、万/亿改为 K/M/B、倒计时分钟后缀。
- 未识别模型的提示改为结构化 warning，由客户端按语言渲染。
- 宿主拆出可测试的纯函数（`aggregateTurns` / `parseSessionTurns` / `dayKey` 等），新增 `node:test` 测试与 `npm test` / `npm run check` 脚本。

## 1.0.1

- 修复冷启动后数据路由不存在的 404（宿主半声明 `inject = ['webServer']`，等 HTTP 载体就绪再注册路由）。
- 客户端首次拉取失败时改为 5 秒后重试，不再卡在「读取失败」等一分钟。
- 移除调试用的 `/diag` 路由。

## 1.0.0

- 首个版本：峰谷状态、今日花费/tokens/缓存命中/峰时占比、余额。
- 侧栏常驻胶囊（独立一行，点击打开面板；折叠时小圆点）。
- 设置页仪表盘：24 小时分布、花费构成、近 14 天趋势、按模型统计、价目表。
- 多帧 zstd 会话日志解码，无需 `zstd` 命令行；15 秒快照缓存，支持强制刷新。
