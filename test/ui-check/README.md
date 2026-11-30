# dsh-usage-peak UI 验收（ui-check 四 flow）

真浏览器回归，跑在 DSH Web GUI 上的实际面板，不 mock 数据。四个 flow 对应发布前必查的四条路径：主路径、旧入口、窄屏、失败态。

## 前置条件

- DSH Web 在 `http://127.0.0.1:59312` 运行，且当前浏览器 profile 已登录（ui-check 用同一个 ego profile，登录态共享）。
- 已安装 `ui-check`（`~/code/project-checks/ui-check`，软链到 `~/.local/bin/ui-check`）。
- 首次进入若被 dsh-purge 欢迎层或 dsh-startup-screen 启动页挡住，先手动点一次；接受后 profile 里不再出现。

## 跑法

```bash
cd plugins/dsh-usage-peak
STAMP=$(date +%Y%m%d-%H%M)
ui-check --config test/ui-check/main.json    --out ui-check-report/$STAMP/main
ui-check --config test/ui-check/legacy.json  --out ui-check-report/$STAMP/legacy
ui-check --config test/ui-check/narrow.json  --out ui-check-report/$STAMP/narrow
ui-check --config test/ui-check/failure.json --out ui-check-report/$STAMP/failure
```

每个目录下有 `report.md`、`result.json`、`shots/`。`report.md` 必须显示 **PASS**，`result.json` 的 `failures` 必须为空。`ui-check-report/` 已在 `.gitignore` 里。

## 四条 flow 各自验什么

| flow | 覆盖 |
| --- | --- |
| `main.json` | 胶囊 → 面板 → 1.7.x 四要素：本月累计、月末预计、较上周、缓存省下，外加页脚扫描行 |
| `legacy.json` | CSV 导出入口、项目下钻（月度行随筛选刷新）、价目输入的可读标签已翻译、保存价目后同步提示 |
| `narrow.json` | 390×844：侧栏抽屉 → 胶囊 → 面板，无横向溢出、标题单行不折行、KPI 仍在 |
| `failure.json` | `/data` 返回 401 时显示「读取失败」+ 重试，且不残留上一份数据 |

## 失败态怎么造

`failure.json` 需要 `/data` 真的失败，不能靠前端 mock：

1. 备份并注入 401（`index.js` 的 `/data` handler 里，方法检查之后）：

   ```js
   sendJson(res, 401, { ok: false, error: 'injected failure for UI acceptance' });
   return;
   ```

2. 重载插件让服务端代码生效：插件管理里把 `dsh-usage-peak` 先 disable 再 enable（或重启 DSH Web）。
3. 确认注入生效：

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' \
     -H "Cookie: $(cat /tmp/cookie.txt)" \
     'http://127.0.0.1:59312/plugin/dsh-usage-peak/data?days=14'
   # 期望 401
   ```

4. 跑 `failure.json`，然后立刻还原 `index.js`、再 disable/enable 一次，最后确认 `/data` 回到 200 且 `version` 正确。

`failure.json` 里 `failOn.httpError` 关掉是故意的：401 是这条 flow 的输入，不是缺陷；预期内的 401 仍会出现在报告的「问题」区，但不应进入失败汇总。

## 已知环境噪音

- beauticode 背景插件会请求 `/__beauticode/ack`（400 / aborted），`/plugins/events` 会 aborted；四份 config 的 `ignoreUrls` 已排除，别把它们算成页面缺陷。
- 窄屏下侧栏默认收起，`[data-usage-widget]` 在 DOM 里但不可见，必须先点 `[aria-label="打开侧边栏"]`；点完胶囊后抽屉不会自动关，用 `press Escape` 收起，面板保留。
- ego 的 `page.evaluate` 传箭头函数字符串不会执行、只回 `{}`；flow 里的 `evaluate.fn` 一律写成 IIFE `"(() => { ... })()"`，断言靠函数内 `throw`。
