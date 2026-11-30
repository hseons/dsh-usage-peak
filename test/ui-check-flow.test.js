// ui-check flow 的静态守卫：CI（ubuntu）跑不了真浏览器，但可以让「flow 配置写坏」
// 在提交时就失败，而不是等到某个 macOS 机器上手工跑一遍才发现。
//
// 这里只断言配置层面的约定，真浏览器验收仍然是 test/ui-check/run.mjs。

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FLOW_DIR = path.join(HERE, 'ui-check');
const FLOWS = ['main', 'legacy', 'narrow', 'failure'];

const readFlow = (name) => JSON.parse(fs.readFileSync(path.join(FLOW_DIR, `${name}.json`), 'utf8'));

// 稳定的 URL 匹配：把 flow 里的 blockUrls glob 变成正则，用来验证 ignoreUrls 真的盖住了它们。
const globToRegExp = (glob) =>
  new RegExp(`^${glob.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);

test('ui-check: 四条 flow 都在，且写了名字与步骤', () => {
  for (const name of FLOWS) {
    const flow = readFlow(name);
    assert.ok(flow.name, `${name}.json 缺 name`);
    assert.ok(Array.isArray(flow.steps) && flow.steps.length > 0, `${name}.json 缺 steps`);
    assert.ok(flow.baseUrl, `${name}.json 缺 baseUrl（run.mjs 会用 --base-url 覆盖，但手工跑仍需它）`);
  }
});

test('ui-check: 每条 flow 都预先拒掉通知权限', () => {
  // DSH Web 会请求通知权限；ego 遇到权限弹窗会停机并要求人工接管，
  // 而 run.mjs 每次都起随机端口的临时实例 = 每次都是新 origin，只能在 CDP 层预先拒绝。
  for (const name of FLOWS) {
    const flow = readFlow(name);
    const entries = flow.permissions || [];
    assert.ok(
      entries.some((entry) => entry.name === 'notifications' && entry.setting === 'denied'),
      `${name}.json 没有 permissions: [{ name: 'notifications', setting: 'denied' }]`,
    );
  }
});

test('ui-check: 每条 flow 都屏蔽启动动画，避免遮住被验收的界面', () => {
  // 本机 profile 里的 dsh-startup-screen 会在首屏播动画；临时实例用的是同一个 profile，
  // 所以必须在页面脚本运行前把它的「已看过」标记写进去。
  for (const name of FLOWS) {
    const flow = readFlow(name);
    const scripts = flow.initScripts || [];
    assert.ok(
      scripts.some((source) => source.includes('dsh-startup-screen:day') && source.includes('dsh-startup-screen:shown')),
      `${name}.json 的 initScripts 没有写 dsh-startup-screen 的两个标记`,
    );
  }
});

test('ui-check: 失败态靠拦截 /data 造，且拦截的请求不计入失败', () => {
  const flow = readFlow('failure');
  const blocked = flow.blockUrls || [];
  assert.ok(blocked.length > 0, 'failure.json 需要 blockUrls 才能在不动源码的前提下造出失败态');
  const ignores = (flow.ignoreUrls || []).map((pattern) => new RegExp(pattern));
  for (const glob of blocked) {
    const matcher = globToRegExp(glob);
    // 造出来的失败必须是「被拦下的请求」，不能因为 loadingFailed 把 flow 判红。
    assert.ok(
      ignores.some((pattern) => pattern.test('/plugin/dsh-usage-peak/data?days=14')),
      `failure.json 的 ignoreUrls 没有盖住 ${glob} 命中的 URL`,
    );
    assert.ok(matcher.test('http://127.0.0.1:1/plugin/dsh-usage-peak/data?days=14'), `${glob} 匹配不到 /data`);
  }
  assert.equal(flow.failOn, undefined, 'failure.json 不该再靠关闭 httpError 来放行失败态');
  assert.ok(
    flow.steps.some((step) => step.waitForText === '读取失败'),
    'failure.json 要断言错误文案',
  );
});

test('ui-check: run.mjs 语法可用，并能列出流程', () => {
  execFileSync(process.execPath, ['--check', path.join(FLOW_DIR, 'run.mjs')], { stdio: 'pipe' });
  const source = fs.readFileSync(path.join(FLOW_DIR, 'run.mjs'), 'utf8');
  for (const name of FLOWS) {
    assert.ok(source.includes(`'${name}'`), `run.mjs 的 FLOWS 里少了 ${name}`);
  }
});
