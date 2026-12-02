# 数据模型（`/plugin/dsh-usage-peak/data`）

这份文档是接口契约：面板、CSV、侧栏胶囊都从同一个 payload 读，字段改名或语义变化要先改这里。
所有金额单位是人民币元，所有 token 数是原始整数，所有时间戳是毫秒 epoch；日期键（`day`、`month.key`）一律按北京时间切分。

## 数据链路

```
~/.dsh/sessions/**/session.v4.jsonl.zstd
        │  decodeSessionFile()   zstd 分帧解压
        ▼
parseSessionMeta()  → 项目（cwd）+ 会话身份（id / createdAt）
sessionIdentity()   → { key: "<workspace>/<sessionDir>", workspace, id, createdAt }
parseSessionTurns() → { t, model, input, cache, output }
        │  collectTurns({ now })   增量索引：mtime + size 未变就复用
        ▼
~/.dsh/cache/dsh-usage-peak/index.json   （纯缓存，可随时删除）
        ▼
aggregateTurns()  → 按北京自然日分桶、按请求开始时刻定价
        ▼
buildSnapshot()   → /data payload
```

## 顶层字段

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `version` | string | 插件版本 |
| `repo` | string | 仓库地址 |
| `generatedAt` | number | 本次快照生成时间（epoch ms） |
| `windowDays` | 7 \| 14 \| 30 | 生效的窗口天数 |
| `now` | object | 当前时刻：`ts`/`day`/`hour`/`minutesIntoHour`/`peak`/`holiday`/`makeup`/`nextAt`/`nextStatus`/`price` |
| `today` | Day | 今天这一天（带 `hours` 与 `ledger`） |
| `hours` | Hour[24] | `today.hours` 的副本 |
| `days` | Day[] | 窗口内逐日，升序，最后一项是今天；空日补零 |
| `week` | object | 窗口最后 7 天的汇总（见下） |
| `month` | object | 本月累计与月末预测（见下） |
| `weekCompare` | object | 本周 vs 上周（见下） |
| `projects` | Project[] | 窗口内按花费降序；`share` 以 `attributedCost` 为基数 |
| `sessions` | object | 会话排行榜 Top 10（见下） |
| `projectOptions` | Project[] | 项目下拉选项，等于全局 `projects` |
| `selectedProject` | object \| null | 下钻时回填的项目，全局请求为 `null` |
| `globalTodayCost` | number | 无视项目过滤的今日全站花费 |
| `models` | Model[] | 每个价目一行，未知模型另起一行 `id: "other"` 且 `estimated: true` |
| `pricing` | Price[] | 当前生效价目；`pricingCustom` 表示是否被用户改过 |
| `scan` | object | 本次扫描自述（见下） |
| `wallet` | object | `balance`/`avgPerDay`/`runwayDays`/`level`(`ok`\|`warn`\|`low`\|`unknown`) |
| `ledger` | object | 外部账本 `~/.dsh/.dshw-usage.json` 的内容与滞后判断 |
| `warnings` | Warn[] | 见「告警码」 |
| `calendar` | object | `years`（已覆盖的节假日年份）等 |

## Day

| 字段 | 含义 |
| --- | --- |
| `day` | `YYYY-MM-DD`（北京） |
| `calls` / `tokens` | 请求数 / 总 token |
| `inputTokens` / `cacheTokens` / `outputTokens` | 计费口径拆分 |
| `cost` | 当日总花费 = `costCache + costMiss + costOut` |
| `costCache` / `costMiss` / `costOut` | 分别按命中价、未命中价、输出价计 |
| `cacheSaved` | 缓存折扣：同批 token 按未命中价 − 命中价 |
| `peakCost` / `valleyCost` | 峰时花费 / 谷时花费 |
| `savingIfValley` | 峰时花费改走谷价能省多少 |
| `peakShare` | `peakCost / cost` |
| `hitRate` | `cacheTokens / (inputTokens + cacheTokens)` |
| `avgTokens` | 每次请求平均 token |
| `firstAt` / `lastAt` | 当日首/末请求时间（epoch ms，无请求为 0） |
| `holiday` | `'holiday'` \| `'makeup'` \| `null` |
| `models` | `{ [priceId]: { calls, cost, tokens } }`，`priceId` 可能是 `other` |
| `hours` | 24 个时段桶：`hour`/`cost`/`calls`/`peak`/`tokens`/`hitRate` |
| `ledger` | 仅 `today` 带：外部账本当日记账，可能为 0 |

## week

`cost`/`calls`/`tokens`/`peakCost`/`costCache`/`costMiss`/`costOut`/`cacheSaved`/`savingIfValley` 为窗口最后 7 天的求和；另有 `peakShare`、`avgPerDay`、`avgTokensPerCall`。窗口不足 7 天时按实际天数。

## month

| 字段 | 含义 |
| --- | --- |
| `key` | `YYYY-MM` |
| `days` | 当月自然日天数（28–31） |
| `doneDays` | 已完整过去的天数 = 今天几号 − 1，1 号时为 0 |
| `calls` / `cost` | 当月至今（含今天） |
| `doneCost` | 只算完整自然日，不含今天 |
| `avgPerDay` | `doneCost / doneDays`；`doneDays === 0` 或完整日无请求时为 `null` |
| `forecast` | `avgPerDay × days`；同样为 `null` 而不是 `0` |

**不变式**：预测只用完整自然日；「没观测到」不等于「花了 0 元」，所以没有完整日流量时两个比率字段都是 `null`，面板隐藏预测而不是显示 `¥0.00`。月累计覆盖范围比 `days` 窗口宽——7 天窗口在月末只覆盖到 24 号以后，读 `days` 会漏算。

## weekCompare

| 字段 | 含义 |
| --- | --- |
| `cost` | 本周（窗口最后 7 天）花费，与 `week.cost` 相同 |
| `previousCost` | 上一周（今天 −13 天 至 今天 −7 天）花费 |
| `calls` / `previousCalls` | 两周请求数 |
| `deltaPercent` | `(cost - previousCost) / previousCost`，上周为 0 时为 `null` |

## sessions

会话身份只来自日志路径，不读消息正文：一个 `session.v4.jsonl.zstd` 属于一个会话，所以身份存在索引的**文件条目**上，不占每行的空间。

| 字段 | 含义 |
| --- | --- |
| `count` | 窗口内出现的会话总数（含未进 Top 10 的） |
| `total` | 全部会话花费合计，等于窗口总额 |
| `rows` | 花费降序 Top 10，见下表 |
| `otherCost` / `otherCalls` / `otherTokens` | 第 11 名及以后的合计；`rows` + `other` 恒等于 `total`，不留黑洞 |

`rows[]`：

| 字段 | 含义 |
| --- | --- |
| `key` | `<workspace 目录名>/<session 目录名>`，无身份的历史行为 `""` |
| `workspace` / `id` | 工作区分组名 / 会话头里的 `id`（缺失时退回目录名） |
| `createdAt` | 会话头的 `createdAt`，缺失为 `null` |
| `project` | `{ key, name, path }` \| `null`，取该会话第一条带项目的请求 |
| `calls` / `tokens` / `cost` | 窗口内该会话的请求数 / token / 花费 |
| `firstAt` / `lastAt` | 窗口内首末请求时间 |
| `models` | `[{ id, label, estimated, calls, cost, tokens }]`，按花费降序；`id: "other"` 表示未知模型估算 |

`otherCost` 用**带符号残差**（`total − shown`）而不是把剩余项再四舍五入一遍：真出现漂移时面板会显示负的「其余」，而不是把差额藏起来。

## scan

`files` 扫描到的会话文件数、`parsed` 本次重解析数、`reused` 索引复用数、`failed` 读取失败数（下次重试）、`pruned` 过期裁剪行数、`dropped` 已删除文件数、`ms` 耗时、`index` 索引来源（`hit`\|`miss`\|`stale`\|`corrupt`）、`indexFile` 路径、`wrote` 是否回写。

`stale` 表示索引版本比当前插件旧（升级后的第一次扫描），属于正常重建，不产生告警；`corrupt` 才是文件读不懂。

## ledger 与滞后

账本来自外部工具，可能落后于会话日志。`stale` 为 `true` 时按以下优先级给 `staleReason`：

1. `date-mismatch`：账本记录的日期不是今天；
2. `zero-today`：账本今日为 0，但日志算出今天有花费；
3. `stale-file`：文件超过一天未更新。

## 告警码

| code | 触发条件 | 面板文案 |
| --- | --- | --- |
| `unknown-model` | 出现价目表里没有的模型（按 Flash 价估算） | 列出前 3 个名字，其余折叠 |
| `pricing-invalid` | 自定义价目表校验失败，已回退默认价目 | 提示重新保存 |
| `calendar-missing` | 窗口跨到没有节假日数据的年份 | 提示该年按工作日处理 |
| `no-sessions` | 会话目录为空且没有解析失败 | 说明「读不到日志」，而不是显示 ¥0 |
| `index-corrupt` | 索引文件损坏，已回退全量扫描 | 提示可以删掉索引 |
| `session-unreadable` | 有会话文件读不出来（权限/IO），带 `count` | 说明这部分花费未计入 |

## CSV

`scope=days`：`day,calls,tokens,cost,cost_cache,cost_miss,cost_out,cache_saved,peak_cost,valley_cost,saving_if_valley,peak_share,hit_rate,holiday`
`scope=projects`：`project,path,calls,tokens,cost,peak_cost,share`
`scope=sessions`：`session,workspace,session_id,project,calls,tokens,cost,first_at,last_at`；超过 10 个会话时追加一行 `other`（`session` 列为 `other`，带合计与残差）。

以 `= + - @` 开头的单元格会被前置 `'`，防止表格软件当公式执行。

## 索引文件

`~/.dsh/cache/dsh-usage-peak/index.json`：

```json
{ "v": 3, "savedAt": 1, "files": { "/abs/session.v4.jsonl.zstd": { "mtimeMs": 1, "size": 2, "project": {"key":"","name":"","path":""}, "session": {"key":"","workspace":"","id":"","createdAt":null}, "rows": [[t, "model", input, cache, output]] } } }
```

- 版本不符（`stale`）、JSON 损坏（`corrupt`）、文件不存在（`miss`）→ 当作没有索引，全量重扫后覆盖。
- v3 相比 v2 多存了 `session`：会话身份按文件存一份，不是每行一份（一行 5 个字段已经够紧，复制 4 个身份字段会让索引翻倍）。升级到 v3 时旧索引被判为 `stale` 并重建一次，本机约 2.3 s。
- 超过 35 天的行在读取时按调用方给的 `now` 裁剪；文件整体超过 20 MB 时按 `mtime` 淘汰四分之一。
- 索引只存 token 数与模型名，不存消息正文。
