# dsh-usage-peak UI 验收（ui-check 六 flow）

真浏览器回归，跑在 DSH Web GUI 上的实际面板，不 mock 数据。六个 flow 对应发布前必查的六条路径：主路径、旧入口、窄屏、失败态、浅色壁纸对比度、会话排行。

## 一条命令

```bash
cd plugins/dsh-usage-peak
npm run uicheck          # 或 node test/ui-check/run.mjs
```

`run.mjs` 自己会把整条链跑完，不需要预先起服务、也不需要手工造失败态：

1. 用 `dsh --profile web --port 0 --no-open` 起一个**临时** DSH Web，从启动日志里取真实端口与 root token；
2. 拿 token 换一次会话 cookie，先 `curl` 一遍 `/plugin/dsh-usage-peak/data` 自检（插件没挂上就直接报错退出，不浪费一次浏览器启动）；
3. 逐条跑六条 flow，每次都把真实端口通过 `--base-url` 传下去，并把 `/?token=…` 作为 bootstrap 首跳，让 ego 拿到登录态；
4. 跑完关掉这个临时 DSH Web，最后打印 `✅/❌ flow /report.md` 汇总行。

退出码：`0` 全 PASS、`1` 有 flow 失败、`2` 环境问题（缺 dsh / 缺 ui-check / 插件没挂上 / 启动超时）。报告默认落在 `ui-check-report/<UTC 时间戳>/<flow>/`（已在 `.gitignore` 里），每个目录有 `report.md`、`result.json`、`shots/`。

常用参数：

| 参数 | 作用 |
| --- | --- |
| `--profile <name>` | 用哪个 profile 起临时 DSH Web，默认 `web`（也可用环境变量 `UI_CHECK_PROFILE`） |
| `--only main,narrow` | 只跑其中几条，逗号分隔 |
| `--out <dir>` | 改写报告目录（默认仓库下 `ui-check-report/<时间戳>`） |
| `--boot-timeout <ms>` | 等服务启动的超时，默认 120000 |
| `--keep` | 跑完不关 DSH Web（调试用，地址与 token 会打印出来） |
| `--require` | 缺工具链时报错（退出码 2）而不是跳过；CI 用这个 |

## 前置条件

- 装了 `dsh`（DeepSeek Harness）与 `ui-check`（`~/code/project-checks/ui-check`，软链到 `~/.local/bin/ui-check`，底层是 ego lite）。
- ego 的 profile 已经登录过 DSH Web 一次。临时实例每次端口不同 = origin 不同，登录态靠 flow 的 bootstrap 首跳现场换，不依赖 profile 里存下的旧 cookie。
- `dsh-startup-screen` 的启动动画与通知权限由 flow 自己挡掉（见下节），不需要手工点。

## 六条 flow 各自验什么

| flow | 覆盖 |
| --- | --- |
| `main.json` | 胶囊 → 面板 → 月度/同比/缓存四要素：本月累计、月末预计、较上周、缓存省下，外加页脚扫描行与「账本滞后提示 vs `ledger.stale`」的自洽断言 |
| `legacy.json` | CSV 导出入口、项目下钻（月度行随筛选刷新）、价目输入的可读标签已翻译、保存价目后同步提示 |
| `narrow.json` | 390×844：侧栏抽屉 → 胶囊 → 面板，无横向溢出、标题单行不折行、KPI 仍在 |
| `failure.json` | `/data` 被拦下时显示「读取失败」+ 重试，且不残留上一份数据 |
| `light.json` | 浅色壁纸（beauticode light tone 的玻璃令牌 + 亮色底）：面板底不透明、KPI hint / 余额胶囊 / 页脚小字对比度 ≥ 4.5:1、侧栏胶囊为实心；再临时摘掉 `data-usage-surface` 做 A/B，同一段文字必须显著变差，防止把 fixture 的巧合当成修复 |
| `sessions.json` | 会话排行：默认收起且只有摘要、展开后出现表格、行数 ≤ 10 且金额降序、点行展开「模型构成」、`/data` 里 `rows + otherCost == sessions.total == 项目合计`（容差 0.01）、会话 key 是「工作区/会话」形状 |

## 失败态怎么造（不再改源码）

`failure.json` 用 CDP 的 `Network.setBlockedURLs` 在浏览器层拦掉 `/plugin/dsh-usage-peak/data*`，客户端的 `fetch` 直接 reject，效果与接口挂掉一致。好处是发布代码里不留任何 test hook，也不用改 `index.js`、disable/enable 插件、跑完再还原。

配套两条约定：

- `blockUrls` 里的 glob 同时被 runner 编译成正则，命中的 URL 在 `ignoreUrls` 里也要盖住——被拦下的请求会记进报告的「已拦截请求」，不该算成页面缺陷。
- `failure.json` 不再关 `failOn.httpError`：没有 401 被真的返回，就没有需要放行的假失败。

## 两条每台机器都要处理的遮挡

临时实例用的是**本机同一个 profile**，所以 profile 全局加载的插件会影响验收：

- **通知权限**：`dsh-pet` 在 `initNotify()` 里发现通知开关是开的、而 `Notification.permission` 仍是 `default` 时会立即 `requestPermission()`；ego 遇到权限弹窗会停机并要求人工接管（`A browser permission prompt for notifications has appeared`），整条 flow 直接判红。每条 flow 用 `initScripts` 在**页面任何脚本之前**把 `Notification.permission` 钉成 `denied`、把 `requestPermission` 换成返回 `denied` 的存根。
- **启动动画**：`dsh-startup-screen` 会在首屏播一段动画并挡住面板。每条 flow 用 `initScripts` 在页面脚本运行前写入 `dsh-startup-screen:shown` / `dsh-startup-screen:day` 两个标记，动画就不会挂载。

> 为什么不用 `permissions: [{ "name": "notifications", "setting": "denied" }]`：那是 `Browser.setPermission`，只能按 **origin** 生效。`run.mjs` 每条 flow 都起随机端口的临时实例，`--base-url` 又是在 CDP 连接建立之后才传进去的，所以真正被访问的 origin 从来没进过白名单——这条配置在动态端口下等于没写。`initScripts` 存根与 origin 无关，才是稳的那一层。历史配置保留着，作为有 origin 的静态场景（比如手工 `ui-check https://...`）的兜底。

这两条都有 `test/ui-check-flow.test.js` 守着——改了 flow 忘了带，`npm test` 就红。

## 在 CI 里

`ci.yml` 只跑 `npm run check`，其中已经包含 flow 配置的静态守卫（上面那份测试）；真浏览器验收要 macOS + Aqua 图形会话 + 已登录过 DSH Web 的 ego profile，托管 runner 给不了。

要跑真浏览器，用 `.github/workflows/ui-check.yml`，**runner 已就绪**：本机 `mumu-mac-mini` 以 LaunchAgent 常驻在 mumu 的登录会话里（`~/Library/LaunchAgents/com.mumu.actions-runner.dsh-usage-peak.plist`，工作目录 `~/actions-runner`，日志 `~/Library/Logs/actions-runner-dsh-usage-peak.log`），标签 `[self-hosted, macOS, dsh-ui-check]`。在 Actions 里点 Run workflow 就直接跑，报告作为 artifact 上传（保留 14 天），`--require` 保证缺工具链时是失败而不是静默跳过。

runner 侧的几条约定：

1. **串行**：一台 GUI 机器同时只能跑一份 ego，`concurrency: ui-check-self-hosted` 让后到的排队，不抢占正在跑的那份。
2. **验的是哪一份代码**：本机 web profile 把 `dsh-usage-peak` link 到 `~/Documents/.../plugins/dsh-usage-peak`，所以 job 验的是那份**工作副本**，不是 checkout 出来的 commit。job 第一步会把「checkout 的 commit」和「工作副本的 commit + 脏状态」都打出来，不一致时给 `::warning::`，不会静默测错东西。
3. **ego 自己拉起**：ego lite 没在跑时 job 会 `open -a` 拉起并等 30 秒；登录态仍由每条 flow 的 bootstrap 首跳现场换，不依赖 profile 里存的旧 cookie。

runner 的 PATH 与 HTTP(S)_PROXY 写在 `~/actions-runner/.env` 里（本机要走 `127.0.0.1:7900` 代理才能连 github.com），`NO_PROXY` 排除 `127.0.0.1`，不影响临时 DSH Web 的本地请求。机器重启后 launchd 自动拉起；ego 大版本升级后要人工开一次浏览器确认 profile 还在。

不挂 `pull_request` 触发：这是公开仓库，self-hosted runner 接 fork PR 等于让人在你的个人 Mac 上执行任意代码。日常提交交给 `ci.yml`，只有改了界面/flow 才点这一趟。

## 已知环境噪音

- beauticode 背景插件会请求 `/__beauticode/ack`（400 / aborted），`/plugins/events` 会 aborted；五份 config 的 `ignoreUrls` 已排除，别把它们算成页面缺陷。
- 窄屏下侧栏默认收起，`[data-usage-widget]` 在 DOM 里但不可见，必须先点 `[aria-label="打开侧边栏"]`；点完胶囊后抽屉不会自动关，用 `press Escape` 收起，面板保留。
- ego 的 `page.evaluate` 传箭头函数字符串不会执行、只回 `{}`；flow 里的 `evaluate.fn` 一律写成 IIFE `"(() => { ... })()"`，断言靠函数内 `throw`。
