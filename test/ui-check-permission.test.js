// 通知权限的静态守卫，和 ui-check-flow.test.js 分开：
// 那份测试管「flow 配置写全了没」，这份只管一件事——每条 flow 都必须在页面脚本
// 运行之前把通知权限钉死，否则 ego 会在半路停机，整条流水线判红。
//
// 为什么单独一个文件：这条约定是 2026-12-01 线上 CI 失败换来的，值得有自己
// 的失败信息，而不是混在一堆 flow 断言里被忽略。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FLOW_DIR = path.join(HERE, 'ui-check');

// 从目录里发现，而不是写死列表：新增 flow 时不会因为忘了改常量而漏检。
const FLOW_FILES = fs
  .readdirSync(FLOW_DIR)
  .filter((name) => name.endsWith('.json'))
  .sort();

const readFlow = (file) => JSON.parse(fs.readFileSync(path.join(FLOW_DIR, file), 'utf8'));

test('ui-check: test/ui-check 下确实有 flow', () => {
  assert.ok(FLOW_FILES.length >= 4, `期望至少四条 flow，实际 ${FLOW_FILES.length} 条`);
});

test('ui-check: 每条 flow 都在 initScripts 里钉死通知权限', () => {
  // `permissions: [{ name: 'notifications', setting: 'denied' }]` 走 Browser.setPermission，
  // 只能按 origin 生效；run.mjs 每条 flow 都用随机端口的临时实例，那个 origin 从来没被覆盖到，
  // 所以 dsh-pet 的 initNotify() 照样弹出权限框，ego 直接停机：
  //   Error: A browser permission prompt for notifications has appeared.
  // initScripts 在页面任何脚本之前执行，与 origin 无关，是唯一稳的一层。
  for (const file of FLOW_FILES) {
    const flow = readFlow(file);
    const scripts = (flow.initScripts || []).filter((source) => typeof source === 'string');
    const guards = scripts.filter(
      (source) =>
        source.includes('Notification') &&
        source.includes('requestPermission') &&
        source.includes('denied'),
    );
    assert.ok(
      guards.length > 0,
      `${file} 的 initScripts 里没有通知权限存根：ego 会在弹窗处停机，整条 flow 判红`,
    );
  }
});

test('ui-check: 存根在页面脚本前生效，且不依赖 permissions 字段', () => {
  const file = FLOW_FILES[0];
  const flow = readFlow(file);
  const stub = (flow.initScripts || []).find(
    (source) => typeof source === 'string' && source.includes('requestPermission'),
  );
  assert.ok(stub, `${file} 缺少存根`);
  // 存根必须同时覆盖读取与请求两个入口：只改 permission 不改 requestPermission，
  // 插件调用时仍会触发真实弹窗。
  const overridesPermission =
    /defineProperty\(\s*Notification\s*,\s*["']permission["']/.test(stub) ||
    /Notification\.permission\s*=/.test(stub);
  assert.ok(overridesPermission, '存根没有改写 Notification.permission');
  assert.match(stub, /requestPermission\s*=/, '存根没有替换 requestPermission');
  assert.match(stub, /Promise\.resolve\(\s*["']denied["']\s*\)/, '存根没有返回 denied');
});
