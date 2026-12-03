import assert from 'node:assert/strict';
import test from 'node:test';
import { classify, report } from '../scripts/catalog-verdict.mjs';

// 这条脚本唯一的价值就是「落后」时给出能照着做的一句话。
// 所以判定必须把「还没轮到 probe」和「probe 跑过仍失败」分开，测试逐条钉住。

const PUBLISHED = '2026-12-02T13:00:24.772Z'; // 1.8.0 真实发布时间
const BEFORE = '2026-12-02T02:37:30Z'; // 当天 02:23 UTC 那次调度
const AFTER = '2026-12-03T02:37:30Z'; // 次日调度

test('目录版本追上 npm：synced，退出 0', () => {
  const r = classify({ npmLatest: '1.8.0', catalogVersion: '1.8.0', publishAt: PUBLISHED, lastProbeAt: BEFORE });
  assert.deepEqual(r, { state: 'synced', synced: true });
  const lines = report(r, { npmLatest: '1.8.0', catalogVersion: '1.8.0', catalogUpdated: '2026-12-03', publishAt: PUBLISHED, lastProbeAt: BEFORE });
  assert.ok(lines.some((l) => l.includes('已同步')));
  // 已同步时不查上游 runs，别印 unknown 误导读者。
  assert.ok(lines[3].includes('skipped'), lines[3]);
  assert.doesNotMatch(lines[3], /unknown/);
});

test('发版后还没跑过 probe：not-yet-probed，明确说等下一次日调度', () => {
  const r = classify({ npmLatest: '1.8.0', catalogVersion: '1.7.3', publishAt: PUBLISHED, lastProbeAt: BEFORE });
  assert.equal(r.state, 'not-yet-probed');
  assert.equal(r.synced, false);
  assert.equal(r.waitMinutes, Math.round((Date.parse(PUBLISHED) - Date.parse(BEFORE)) / 60000));
  const lines = report(r, { npmLatest: '1.8.0', catalogVersion: '1.7.3', catalogUpdated: '2026-12-01', publishAt: PUBLISHED, lastProbeAt: BEFORE }).join('\n');
  assert.match(lines, /还没轮到 probe/);
  assert.match(lines, /10:23/);
  assert.doesNotMatch(lines, /probe 失败/);
});

test('发版后 probe 已经跑过仍落后：probe-missed，指向上游日志', () => {
  const r = classify({ npmLatest: '1.8.0', catalogVersion: '1.7.3', publishAt: PUBLISHED, lastProbeAt: AFTER });
  assert.equal(r.state, 'probe-missed');
  assert.ok(r.probeLagMinutes > 0);
  const lines = report(r, { npmLatest: '1.8.0', catalogVersion: '1.7.3', catalogUpdated: '2026-12-03', publishAt: PUBLISHED, lastProbeAt: AFTER }).join('\n');
  assert.match(lines, /已经成功跑过一次 probe/);
  assert.match(lines, /tarball/);
});

test('恰好同一次调度边界（probe 启动时间 == 发布时间）算已覆盖，不自我安慰', () => {
  const r = classify({ npmLatest: '1.8.0', catalogVersion: '1.7.3', publishAt: PUBLISHED, lastProbeAt: PUBLISHED });
  assert.equal(r.state, 'probe-missed');
});

test('拿不到上游调度时间：unknown-probe，不许猜', () => {
  const r = classify({ npmLatest: '1.8.0', catalogVersion: '1.7.3', publishAt: PUBLISHED, lastProbeAt: null });
  assert.equal(r.state, 'unknown-probe');
  assert.equal(r.synced, false);
  const lines = report(r, { npmLatest: '1.8.0', catalogVersion: '1.7.3', catalogUpdated: '2026-12-01', publishAt: PUBLISHED, lastProbeAt: null }).join('\n');
  assert.match(lines, /无法判断/);
  assert.doesNotMatch(lines, /还没轮到/);
});

test('拿不到发布时间：unknown-publish-time，仍报落后', () => {
  const r = classify({ npmLatest: '1.8.0', catalogVersion: '1.7.3', publishAt: undefined, lastProbeAt: AFTER });
  assert.equal(r.state, 'unknown-publish-time');
  assert.equal(r.synced, false);
});

test('缺 npm latest / 缺目录版本：各自单列状态，不落到默认分支', () => {
  assert.equal(classify({ npmLatest: undefined, catalogVersion: '1.7.3' }).state, 'no-npm-latest');
  assert.equal(classify({ npmLatest: '1.8.0', catalogVersion: undefined }).state, 'no-catalog-version');
});

test('report 首行固定给 npm 版本与发布时间，方便贴进 issue', () => {
  const r = classify({ npmLatest: '1.8.0', catalogVersion: '1.7.3', publishAt: PUBLISHED, lastProbeAt: BEFORE });
  const lines = report(r, { npmLatest: '1.8.0', catalogVersion: '1.7.3', catalogUpdated: '2026-12-01', publishAt: PUBLISHED, lastProbeAt: BEFORE });
  assert.match(lines[0], /^npm latest\s+: 1\.8\.0\s+\(published 2026-12-02T13:00:24\.772Z\)$/);
  assert.match(lines[1], /^catalog version : 1\.7\.3$/);
  assert.match(lines[3], /^last probe run\s+: 2026-12-02T02:37:30Z$/);
});
