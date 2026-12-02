#!/usr/bin/env node
// 发版后核对：市场目录里的本插件版本是否已经追上 npm dist-tags.latest。
//
// 背景：awesome-dsh-plugin 的 build-site.yml 只在每天 02:23 UTC 跑一次全量 probe，
// push 构建故意不 probe（避免打爆 api.npmjs.org 限流）。所以刚发布完的版本会在
// plugins.json 里滞后最多约一天，这不是发布链路失败。
//
// 所以「落后」必须分成两种：发版后上游还没跑过 probe（等就行），和发版后跑过仍落后
// （上游 probe 大概率对本包报错，要去查日志）。判定在 catalog-verdict.mjs 里，纯函数。
//
// 退出码：0 = 一致；1 = 目录落后（附原因）；2 = 抓取/解析失败。

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { classify, report } from './catalog-verdict.mjs';

// 允许用环境变量覆盖，便于在本地验证失败分支（落后 / 抓取失败）与上游调度时间。
const CATALOG_URL = process.env.DSH_CATALOG_URL || 'https://awesome-dsh-plugin.com/plugins.json';
const REGISTRY_URL = process.env.DSH_REGISTRY_URL || 'https://registry.npmjs.org';
const PROBE_RUNS_URL =
  process.env.DSH_PROBE_RUNS_URL ||
  'https://api.github.com/repos/awesome-dsh-plugin/awesome-dsh-plugin/actions/workflows/build-site.yml/runs?per_page=20';
// 目录 JSON 约 20 MB（gzip 约 5 MB）；慢网络下 20 KB/s 要 4 分钟以上，留足余量。
const TIMEOUT_MS = Number(process.env.DSH_CATALOG_TIMEOUT_MS) || 600_000;
// 上游调度时间是辅助信息，拿不到就照旧报「落后」，不值得为此等满 10 分钟。
const PROBE_TIMEOUT_MS = Number(process.env.DSH_PROBE_TIMEOUT_MS) || 15_000;

const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
const name = pkg.name;

async function getJson(url, timeout = TIMEOUT_MS) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeout),
    headers: { 'user-agent': `dsh-usage-peak/${pkg.version} catalog-check` },
  });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

async function lastSuccessfulProbe() {
  try {
    const runs = await getJson(PROBE_RUNS_URL, PROBE_TIMEOUT_MS);
    const ok = (runs.workflow_runs || []).filter((r) => r.conclusion === 'success' && r.created_at);
    if (!ok.length) return null;
    return ok.reduce((a, b) => (Date.parse(a.created_at) >= Date.parse(b.created_at) ? a : b)).created_at;
  } catch {
    return null; // 辅助信息：限流/离线就当不知道，交给 verdict 说「无法判断」
  }
}

let registry;
let catalog;
try {
  [registry, catalog] = await Promise.all([
    getJson(`${REGISTRY_URL}/${name}`),
    getJson(CATALOG_URL),
  ]);
} catch (err) {
  console.error(`抓取失败：${err.message}`);
  if (/timeout|aborted/i.test(err.message)) {
    console.error(`网络慢可以放宽超时：DSH_CATALOG_TIMEOUT_MS=${TIMEOUT_MS * 3} npm run catalog:check`);
  }
  process.exit(2);
}

const npmLatest = registry['dist-tags']?.latest;
const entry = (catalog.plugins || []).find((p) => p.name === name);
const catalogVersion = entry?.version;

if (!npmLatest) {
  console.error('npm registry 没有返回 dist-tags.latest');
  process.exit(2);
}
if (!entry) {
  console.error(`市场目录 ${CATALOG_URL} 里没有 ${name}`);
  process.exit(2);
}
if (!catalogVersion) {
  console.error(`市场目录里 ${name} 没有 version 字段（probe 可能失败）`);
  process.exit(2);
}

if (pkg.version !== npmLatest) {
  console.warn(`本地 package.json 是 ${pkg.version}，与 npm latest ${npmLatest} 不一致（本地改动尚未发布？）`);
}

const publishAt = registry.time?.[npmLatest];
// 已同步就不必打 GitHub API。
const lastProbeAt = catalogVersion === npmLatest ? null : await lastSuccessfulProbe();
const result = classify({ npmLatest, catalogVersion, publishAt, lastProbeAt });

for (const line of report(result, {
  npmLatest,
  catalogVersion,
  catalogUpdated: catalog.updated,
  publishAt,
  lastProbeAt,
})) {
  console.log(line);
}

process.exit(result.synced ? 0 : 1);
