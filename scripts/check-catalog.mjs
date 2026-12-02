#!/usr/bin/env node
// 发版后核对：市场目录里的本插件版本是否已经追上 npm dist-tags.latest。
//
// 背景：awesome-dsh-plugin 的 build-site.yml 只在每天 02:23 UTC 跑一次全量 probe，
// push 构建故意不 probe（避免打爆 api.npmjs.org 限流）。所以刚发布完的版本会在
// plugins.json 里滞后最多约一天，这不是发布链路失败。连续两次日调度仍是旧版本，
// 才需要去上游查 probe 是否对本包报错。
//
// 退出码：0 = 一致；1 = 目录落后（等下一次日调度）；2 = 抓取/解析失败。

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// 允许用环境变量覆盖，便于在本地验证失败分支（落后 / 抓取失败）。
const CATALOG_URL = process.env.DSH_CATALOG_URL || 'https://awesome-dsh-plugin.com/plugins.json';
const REGISTRY_URL = process.env.DSH_REGISTRY_URL || 'https://registry.npmjs.org';
// 目录 JSON 约 20 MB（gzip 约 5 MB）；慢网络下 20 KB/s 要 4 分钟以上，留足余量。
const TIMEOUT_MS = Number(process.env.DSH_CATALOG_TIMEOUT_MS) || 600_000;

const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
const name = pkg.name;

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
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

console.log(`npm latest      : ${npmLatest}`);
console.log(`catalog version : ${catalogVersion}`);
console.log(`catalog updated : ${catalog.updated || 'unknown'}`);
if (pkg.version !== npmLatest) {
  console.warn(`本地 package.json 是 ${pkg.version}，与 npm latest ${npmLatest} 不一致（本地改动尚未发布？）`);
}

if (catalogVersion === npmLatest) {
  console.log('OK：市场目录已同步');
  process.exit(0);
}

console.log(`落后：目录还停在 ${catalogVersion}。上游 probe 每天 02:23 UTC 跑一次，等下一次日调度后再抓；`);
console.log('连续两次调度仍是旧版本，再去 upstream 仓库看 probe 日志（tarball 字段解析 / exports 形状）。');
process.exit(1);
