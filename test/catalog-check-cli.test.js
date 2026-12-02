import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import test from 'node:test';

// scripts/check-catalog.mjs 的接线测试：真起一个本地 HTTP 服务喂 registry / catalog /
// 上游 runs，确认「退出码 + 结论文案」对得上。不发外网请求，CI 可跑。

const PUBLISHED = '2026-12-02T13:00:24.772Z';
const BEFORE = '2026-12-02T02:37:30Z';
const AFTER = '2026-12-03T02:37:30Z';
const SCRIPT = new URL('../scripts/check-catalog.mjs', import.meta.url).pathname;

function serve(payloads) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      // 脚本会往 registry 基址后拼包名，按前缀匹配。
      const key = Object.keys(payloads).find((k) => req.url === k || req.url.startsWith(`${k}/`));
      const body = payloads[key];
      if (!body) {
        res.writeHead(404).end('nope');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

// 必须 async spawn：spawnSync 会阻塞本进程的事件循环，测试内起的 HTTP 服务就答不了子进程。
function run(base, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT], {
      env: {
      ...process.env,
      DSH_REGISTRY_URL: `${base}/registry`,
      DSH_CATALOG_URL: `${base}/catalog`,
      DSH_PROBE_RUNS_URL: `${base}/runs`,
      DSH_PROBE_TIMEOUT_MS: '3000',
        ...extraEnv,
      },
    });
    let stdout = '';
    let stderr = '';
    const killer = setTimeout(() => child.kill('SIGKILL'), 15_000);
    child.stdout.on('data', (b) => (stdout += b));
    child.stderr.on('data', (b) => (stderr += b));
    child.on('close', (status) => {
      clearTimeout(killer);
      resolve({ status, stdout, stderr });
    });
  });
}

function registry(version) {
  return { 'dist-tags': { latest: version }, time: { [version]: PUBLISHED } };
}

function catalog(version) {
  return { updated: '2026-12-01', plugins: [{ name: 'dsh-usage-peak', version }] };
}

function runs(...dates) {
  return { workflow_runs: dates.map((d) => ({ conclusion: 'success', created_at: d })) };
}

const CASES = [
  {
    title: '已同步 → 退出 0',
    payloads: { '/registry': registry('1.8.0'), '/catalog': catalog('1.8.0'), '/runs': runs(BEFORE) },
    code: 0,
    match: /已同步/,
  },
  {
    title: '发版后还没跑过 probe → 退出 1，说等日调度',
    payloads: { '/registry': registry('1.8.0'), '/catalog': catalog('1.7.3'), '/runs': runs(BEFORE) },
    code: 1,
    match: /还没轮到 probe/,
  },
  {
    title: '发版后跑过仍落后 → 退出 1，指向上游日志',
    payloads: { '/registry': registry('1.8.0'), '/catalog': catalog('1.7.3'), '/runs': runs(BEFORE, AFTER) },
    code: 1,
    match: /tarball/,
  },
  {
    title: '上游 runs 404 → 不许猜，仍退出 1',
    payloads: { '/registry': registry('1.8.0'), '/catalog': catalog('1.7.3') },
    code: 1,
    match: /无法判断上游是否已经覆盖本版本/,
  },
  {
    title: '目录里没有本插件 → 退出 2',
    payloads: {
      '/registry': registry('1.8.0'),
      '/catalog': { updated: '2026-12-01', plugins: [{ name: 'other-plugin', version: '1.0.0' }] },
      '/runs': runs(BEFORE),
    },
    code: 2,
    match: /里没有 dsh-usage-peak/,
  },
  {
    title: '目录条目缺 version（probe 写坏）→ 退出 2',
    payloads: {
      '/registry': registry('1.8.0'),
      '/catalog': { updated: '2026-12-01', plugins: [{ name: 'dsh-usage-peak' }] },
      '/runs': runs(BEFORE),
    },
    code: 2,
    match: /没有 version 字段/,
  },
  {
    title: 'registry 404 → 退出 2，报出具体 URL',
    payloads: { '/catalog': catalog('1.7.3'), '/runs': runs(BEFORE) },
    code: 2,
    match: /抓取失败：.*\/registry\/dsh-usage-peak -> HTTP 404/,
  },
];

test('check-catalog 接线：每个分支的退出码与结论', async (t) => {
  for (const c of CASES) {
    const { server, base } = await serve(c.payloads);
    try {
      const out = await run(base);
      const text = `${out.stdout}${out.stderr}`;
      assert.equal(out.status, c.code, `${c.title}\n${text}`);
      assert.match(text, c.match, c.title);
    } finally {
      server.close();
    }
  }
  t.diagnostic(`${CASES.length} 个分支`);
});

test('上游 runs 卡住不响应时，只等 PROBE_TIMEOUT 就照常出结论，不挂死', async () => {
  const payloads = { '/registry': registry('1.8.0'), '/catalog': catalog('1.7.3') };
  const { server, base } = await serve(payloads);
  // /runs 落在 serve() 的 404 之外：单独接管，永不响应。
  server.removeAllListeners('request');
  server.on('request', (req, res) => {
    if (req.url === '/runs') return;
    const key = Object.keys(payloads).find((k) => req.url === k || req.url.startsWith(`${k}/`));
    const body = payloads[key];
    if (!body) return res.writeHead(404).end('nope');
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  try {
    const t0 = Date.now();
    const out = await run(base, { DSH_PROBE_TIMEOUT_MS: '500' });
    assert.equal(out.status, 1, out.stderr);
    assert.match(out.stdout, /无法判断上游是否已经覆盖本版本/);
    assert.ok(Date.now() - t0 < 8000, '不该等到子进程被杀');
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});

test('抓取超时 → 退出 2 并给出放宽超时的命令，而不是干等', async () => {
  const { server, base } = await serve({ '/catalog': catalog('1.7.3'), '/runs': runs(BEFORE) });
  server.removeAllListeners('request');
  server.on('request', (req, res) => {
    if (req.url.startsWith('/registry')) return; // 永不响应，逼出 AbortSignal.timeout
    const key = Object.keys({ '/catalog': 1 }).find((k) => req.url.startsWith(k));
    if (!key) return res.writeHead(404).end('nope');
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(catalog('1.7.3')));
  });
  try {
    const out = await run(base, { DSH_CATALOG_TIMEOUT_MS: '400' });
    assert.equal(out.status, 2, out.stderr);
    assert.match(out.stderr, /DSH_CATALOG_TIMEOUT_MS=\d+ npm run catalog:check/);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});
