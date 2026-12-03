# dsh-usage-peak 下一步规划

> 盘点时间：2026-11-30 10:20（Asia/Shanghai）
> 基线版本：v1.6.7（npm latest、GitHub 一致），测试 49 条全绿，`/plugin/dsh-usage-peak/data` 在 127.0.0.1:59312 正常返回（未登录请求 401，鉴权生效）。

## 一、现状事实（不是猜测）

| 项 | 实测值 |
| --- | --- |
| 会话文件 | `~/.dsh/sessions` 下 148 个 `session.v4.jsonl.zstd`，共 143 MB |
| 解析出的请求 | 26,955 条；序列化后 6.2 MB |
| 冷启动 `collectTurns()` | **2,224 ms**；之后 `buildSnapshot()` 仅 24 ms |
| 近 2 天有变化的文件 | 13 / 148（约 9%） |
| 模型分布（全量） | deepseek-flash 26,643；gpt-6.1-sol 261（「其他」估算）；deepseek-v4-pro 45 |
| 近 14 天（今天） | 今日 370 次请求、¥4.21；余额 ¥19.11；可撑 2.65 天（已低于 3 天红线） |
| 账本交叉校验 | `.dshw-usage.json` 的 `history["2026-11-30"]` 与 `todayUsage` 都是 0，而日志算出今日 ¥4.21，两者矛盾但面板目前并排展示、不解释 |
| 项目数 | 近 14 天 13 个 |

**结论**：功能面（峰谷、花费、项目、模型、CSV、预警、自定义价目）已经完整，继续堆图表边际收益很低。真正拖后腿的是两件事：**第一次打开要等 2.2 秒**，以及**数据口径不自证**（空态/账本矛盾/未知模型都靠用户自己猜）。下一步按「可信度 → 省钱决策 → 工程化」三批推进，不再加纯展示型图表。

## 二、v1.7.0 可信度与速度（优先）

### 1. 冷启动增量索引（2.2s → <300ms）

- 问题：`collectTurns()`（index.js:328）每次进程启动都重解全部 148 个文件；`fileCache` 只在内存，DSH 重启即失效。日志会继续长，冷启动只会更慢。
- 做法：把 `fileCache` 落盘到 `~/.dsh/cache/dsh-usage-peak/index.json`，键为文件绝对路径，值为 `{ mtimeMs, size, turns }`，turns 用紧凑数组存（`[t, modelId, input, cache, output, projectKey]`），启动时只解析 mtime/size 变化的文件。索引读坏、版本不符、写入失败一律**回退全量扫描**，并在 `scan` 元数据里标 `index: "fallback"`。
- 边界：索引按天裁剪（只保留 30 天内的 turn），体积上限 20 MB，超限整份重建；文件被删除时同步删条目。
- 验收：同一台机器第二次进程启动 `collectTurns()` < 300 ms；13 个变化文件只触发 13 次解码（`scan.parsed === 13`）；删除索引后结果与全量一致（对 26,955 条 turns 做深比较断言）。
- 涉及：`index.js`（collectTurns / 新增 index 读写纯函数）、`test/core.test.js`。
- 工作量：0.5 天。

### 2. 扫描自述 + `doctor` 命令（空态不再静默）

- 问题：读不到数据时面板只显示空态；DSH 改日志格式时用户无法判断是「没用量」还是「插件坏了」。
- 做法：`buildSnapshot` 增加 `scan: { files, parsed, reused, failed, ms, index }`；面板页脚显示「扫描 148 个会话 · 复用 135 · 失败 0 · 耗时 0.3s」。新增 `node index.js --doctor`（或 `npm run doctor`），打印扫描路径、文件数、解析失败文件与首条错误、模型清单、账本状态。
- 验收：空目录、损坏 zstd、格式变更三种情况各有一条测试，分别给出可读原因；doctor 在真实机器上输出与 `/data` 的 scan 一致。
- 涉及：`index.js`、`client.js`（页脚）、`test/core.test.js`。
- 工作量：0.5 天。

### 3. 账本口径显式化

- 问题：今日日志 ¥4.21 与账本 `todayUsage: 0` 并列，用户会以为插件算错。账本的 `updatedAt` 是今天，但当日记录为 0，属于「账本未更新」而不是「没有消费」。
- 做法：`readLedger()` 增 `stale`（当日记录为 0 且计算值 > 0，或 `updatedAt` 距今 > 24h），面板在余额旁标注「账本今日未更新 · 以会话日志为准」，`/data` 的 `ledger` 字段带 `stale` 与 `source`。
- 验收：stale / 正常 / 账本文件缺失三种状态有测试；面板文案 zh/en 同步。
- 涉及：`index.js`、`client.js`、locale 字典（client.js 内联 dicts）、`test/core.test.js`。
- 工作量：2 小时。

### 4. 价目窗口核对并标注依据

- 事实待确认：README 写「峰时 = 工作日 09:00–12:00、14:00–18:00」，与现行 DeepSeek 官方优惠时段是否为同一口径需要用官网价格页核对（本机 web_search 不可用，需人工打开 https://api-docs.deepseek.com/quick_start/pricing 确认）。
- 两种处理，二选一：
  - 官方确为 09:00–12:00 / 14:00–18:00：README 补「依据：官方价格页，核对日期 2026-11-30」，价目表加来源链接。
  - 官方为 00:30–08:30 优惠：把默认窗口改成官方口径，同时把「自定义价目」明确成「自定义窗口 + 单价」的能力（当前只能改单价，不能改窗口），避免默认值误导。
- 验收：`isPeakAt` 的第 4 条测试改为对照官方文档的边界；面板价目表旁显示「官方默认 / 自定义」标签与核对日期。
- 工作量：1 小时（不含改窗口；若需改窗口另加 0.5 天）。

## 三、v1.7.1 省钱决策

> 状态：5、6、8 已在 1.7.1 交付；7（会话 Top10）已在 1.8.0 交付。

### 5. 缓存 ROI（今日 / 窗口）— 已完成

- 现状只显示命中率，没有金额。DeepSeek 缓存命中价是输入价的 1/50，这是最能指导「要不要复用上下文」的数字。
- 做法：`addTurn` 累计 `cacheSaved += cache*(miss-hit)/1e6`，今日 KPI 增「缓存省下 ¥X」，窗口趋势悬停加同字段；自定义价目下自动按新单价重算。
- 验收：默认价目下 `cacheSaved === cacheTokens * 0.98 / 1e6`；自定义价目测试一条；CSV 日表增列。
- 工作量：2 小时。

### 6. 本月累计 + 月末预测 — 已完成

- 实际做法：`/data` 增 `month: { key, days, doneDays, calls, cost, doneCost, avgPerDay, forecast }`；外推用**当月已完成自然日**的日均 × 当月天数（不含今天）。原计划的「近 7 个完整日」会在月初和长假后失真，当月均值更稳，也少一个边界条件。
- 验收：跨月边界（1 号只有 0 个完整日）回落为「数据不足」；预测值有测试；`?days=` 白名单不变（月度是独立字段，不进窗口枚举）。
- 工作量：0.5 天。

### 7. 会话排行榜 Top 10 — 已完成（1.8.0）

- 实际做法：`/data` 增 `sessions: { count, total, otherCost, otherCalls, otherTokens, rows }`，`rows` 为花费降序 Top 10，每行带 `key`/`workspace`/`id`/`createdAt`/`project`/`calls`/`tokens`/`cost`/`firstAt`/`lastAt`/`models`。面板在项目表下方加可折叠区块，展开后点会话可看模型构成；超过 10 个会话补一行「其余 N 个会话」。
- 与最初计划的一处差异：身份存在索引的**文件条目**上（`session` 字段），不是给每行加字段——一个日志文件只属于一个会话，按行复制会让索引翻倍。因此 `INDEX_VERSION` 2 → 3，旧索引判为 `stale` 并重建一次（本机 2.3 s），且升级不触发「索引损坏」告警。
- 收尾时补的两处：会话文件读不出来（权限/IO）现在计入 `session-unreadable` 告警，不再让花费静默缺失；`scope=sessions` 导出带 `other` 残差行，CSV 与面板口径一致。
- 验收：单会话（含索引回读身份）、空会话、损坏文件（截断帧 + 权限拒绝）三种测试；Top 10 + 残差 = 窗口总额（0.01 容差）；HTTP 导出按项目过滤。测试 64 → 73。
- 工作量：0.5 天。

### 8. 周同比 — 已完成

- 实际做法：`/data` 增 `weekCompare: { cost, previousCost, deltaPercent, calls, previousCalls }`，本周 = 窗口最后 7 天，上周 = 今天 −13 至 −7 天；上周为 0 时 `deltaPercent` 为 `null`，面板显示 `—`。趋势图对比细线未做（放弃：又多一条线，读数成本大于收益）。
- 验收：跨窗口边界测试（只有 3 天历史时返回 null 并标注原因）。
- 工作量：0.5 天。

## 四、v1.8.0 工程与分发

### 9. GitHub Actions — 已完成（1.7.1）

- `node 22/24 × ubuntu/macos`：`npm test`、`npm run check`、`npm pack --dry-run`；PR 必过。现在 49 条测试只在本地跑过，宿主升级（0.2.2-rc.5 → 下一版）没有自动闸门。

### 10. UI 巡检纳入交付流程 — 已完成（1.7.3）

- 实际做法：`npm run uicheck`（`test/ui-check/run.mjs`）一条命令起临时 DSH Web（`--port 0`），从启动日志取端口与 root token，用 `/?token=…` 换会话 cookie 自检 `/data`，再跑四条 flow（主路径 / 旧入口 / 窄屏 390×844 / 失败态），跑完关掉临时实例。报告落 `ui-check-report/<时间戳>/`，`report.md` 必须 PASS。
- 与最初计划的两处差异：失败态没走「env 开关注入 401」，改用 CDP `Network.setBlockedURLs` 在浏览器层拦 `/plugin/dsh-usage-peak/data*`，发布代码里不留 test hook；真浏览器 job 需要 macOS + 已登录 GUI 会话（ego lite 只有 macOS/Windows 安装包），因此 `ui-check.yml` 是手动触发的 self-hosted job，而 flow 配置本身由 `test/ui-check-flow.test.js` 在 `ci.yml` 里守。
- 验收：`npm run check` 64 条全绿；`npm run uicheck` 四 flow 全 PASS；退出码分支（SKIP 0 / `--require` 2 / `--only` 不匹配 2）各验一次。
- 后续（2026-12-01）：自建 runner 落地，`ui-check.yml` 从「等一台 runner」变成「点了就真跑」。本机 `mumu-mac-mini` 以 LaunchAgent 常驻在 Aqua 登录会话（标签 `[self-hosted, macOS, dsh-ui-check]`），job 里补了工具链自检、ego 存活兜底、发起前打印「被验的是哪一份工作副本 + 脏状态」、`concurrency` 串行化。仍不挂 `pull_request`：公开仓库给 fork PR 开 self-hosted runner，等于把个人 Mac 交给陌生人执行任意代码。
- 第五条 flow（2026-12-01）：`test/ui-check/light.json` 补上「浅色自定义壁纸」这一格。起因是手机壁纸那种高亮背景下，beauticode 把宿主 bg 令牌改成半透明玻璃，面板的 KPI hint、账本滞后提示、余额胶囊标签几乎看不见——四条 flow 全 PASS 也发现不了，因为它们都在宿主默认深色底上跑。flow 现在把亮色壁纸与玻璃令牌一起注入，量面板底是否不透明、三个锚点是否 ≥ 4.5:1，并临时摘掉 `data-usage-surface` 再量一次作 A/B，防止把 fixture 的巧合当成修复。修复本身只作用在本插件（`installSurfaceStyle()` 注入 scoped 令牌），不动全局配色。

### 11. 口径文档 `docs/data-model.md`

- 写清：请求开始计价、缓存命中定义、未知模型按 Flash 估算且金额带 `≈`、账本与日志的差异、项目归属优先级（cwd > slug）、索引与快照缓存的生命周期。README 对应段落改为链接，避免两处口径漂移。

### 12. 兼容性自动比对

- `npm run compat`：读取宿主 `package.json` 的 `@deepseek-ai/dsh` 版本，与 `dsh.compatibility.dshReleases` 对照，不在白名单时打印「未验证版本，请先跑测试」。发布前必跑。

### 13. 发版后核对市场目录（2026-12-02 落地）

- `npm run catalog:check`（`scripts/check-catalog.mjs` + 判定纯函数 `scripts/catalog-verdict.mjs`）：抓 `https://awesome-dsh-plugin.com/plugins.json` 与 npm `dist-tags.latest`，比对目录里本插件的 `version`。0 = 已同步，1 = 目录落后（附原因），2 = 抓取/解析失败。
- 「落后」不再是同一句话，脚本会把 1 分成三种，因为处置完全不同：
  - `not-yet-probed`：上游最后一次**成功**的全量 probe 早于本版本发布时间 → 发版后还没轮到，等下一次日调度即可，不是发布链路问题。
  - `probe-missed`：发版后上游已经成功跑过 probe（`created_at ≥ 发布时间`），目录仍是旧版本 → probe 大概率对本包报错，去 upstream `build-site.yml` 那次运行看日志（tarball 字段解析、包 `exports` 形状）。
  - `unknown-probe`：GitHub API 限流/离线拿不到调度时间 → 明确说「无法判断」，不臆测成「还没轮到」；`DSH_PROBE_TIMEOUT_MS`（默认 15 s）控制这次辅助查询，超时只影响结论精度，不影响退出码。
- 为什么要单独一条：upstream `build-site.yml` 只在每天 02:23 UTC（cron `23 2 * * *`）跑一次全量 probe，push 构建故意不 probe 以免打爆 api.npmjs.org 限流。发布完当天抓到的仍是旧快照，属正常滞后。
- 市场页本身不显示版本号（`/p/hseons/dsh-usage-peak/` 只有安装命令），`catalog.json` 也不带 `version`；版本口径只看 `plugins.json` 的 `version` 字段。
- 首轮核对（2026-12-02，1.7.x）：`plugins.json` 快照 `updated: 2026-12-01`，本插件 `version: 1.7.3`，与 npm/registry.npmmirror/腾讯云镜像的 `latest` 一致，1.7.x 已可见。
- 1.8.0 核对（2026-12-02 21:36 CST）：npm `latest = 1.8.0`（`2026-12-02T13:00:24.772Z` 发布）、npmmirror 与腾讯云镜像同为 1.8.0、GitHub release `v1.8.0`（`2026-12-02T13:02:09Z`）与 tag 指向 `864ee6a` 齐备；目录仍是 `updated: 2026-12-01` / `1.7.3`，上游最后一次成功 probe 为 `2026-12-02T02:37:30Z`，早于发布 623 分钟 → 判 `not-yet-probed`。下一次日调度 2026-12-03 02:23 UTC（北京 10:23）后再跑一次；若届时仍是 1.7.3 且 `last probe run` 已晚于发布时间，就按 `probe-missed` 去上游查日志。
- 1.8.0 复核对（2026-12-03 19:10 CST，第二次日调度后）：目录 `updated: 2026-12-02`、本插件 `version: 1.8.0`，`npm run catalog:check` 退出 0（`OK：市场目录已同步`）；上游 `build-site` 在 `2026-12-03T02:39:05Z` 那次运行 `success`，市场页 `last-modified` 为 `2026-12-03T06:58:29Z`。一次调度即追平，未出现 `probe-missed`，不需要动上游。
- 抓取开销：`plugins.json` 约 20 MB（gzip 约 5 MB），本机满速抓一次约 6–7 分钟；`DSH_CATALOG_TIMEOUT_MS`（默认 600 000）可放宽，超时退出 2 时会直接打印该命令。
- 测试：`test/catalog-verdict.test.js`（8 条，纯判定）与 `test/catalog-check-cli.test.js`（4 条，真起本地 HTTP 服务跑脚本，覆盖同步/未 probe/已 probe 仍落后/runs 卡死/超时提示/目录缺条目/目录缺 version/404）。

## 五、执行顺序

1. **第一刀：1 + 2 合并提交**（都在重写 `collectTurns`，一次改完，避免两次动同一段热路径）。
2. 3（账本口径）→ 4（价目核对，需人工确认官网）。
3. 5（缓存 ROI，最便宜、最有说服力）→ 6（月末预测）→ 7（会话排行，1.8.0）→ 8（周同比）。
4. 9（已随 1.7.1 完成）→ 10（已随 1.7.3 完成）→ 11 → 12 收尾，随 v1.8.0 发版（npm + GitHub tag + 市场条目同步）。

总计约 3.5 个工作日，按版本切三刀，每刀独立可发。

## 六、明确不做（本期）

- 多机/云端同步账单：需要服务端与凭据，超出「本地只读」定位。
- 系统级通知/托盘提醒：浏览器权限与宿主能力不确定，先做胶囊内文案，等有真实需求再说。
- 更多图表类型（饼图/桑基图）：现有 KPI + 柱状已覆盖决策，加图只增维护面。
- 读取消息正文做「按对话主题」统计：隐私成本高，收益不明确。
