#!/usr/bin/env node
/**
 * ui-check 编排器：一条命令跑完 test/ui-check 下登记的全部 flow。
 *
 * 它自己做三件事，取代原来「手工起 59312 上的 DSH Web + 手工注入 401」：
 *   1. 用 --port 0 起一个临时 DSH Web，从日志里取真实端口和登录 token；
 *   2. 先访问一次 /?token=… 让 ego 拿到 dsh-auth cookie，再跑 flow；
 *   3. 跑完关掉这个 DSH Web，把 report 路径汇总出来。
 *
 * 用法：
 *   node test/ui-check/run.mjs                  # 本机，默认 web profile
 *   node test/ui-check/run.mjs --profile web    # 指定 profile
 *   node test/ui-check/run.mjs --require        # 缺工具链时报错而不是跳过（CI 用）
 *   node test/ui-check/run.mjs --lock-timeout 900000   # 排队等 ego 的上限，默认 15 分钟
 *
 * 一台机器同时只能跑一个 ui-check（CI 与本地共用同一个 ego lite），后来的会排队。
 *
 * 退出码：0 = 全部 PASS（或缺工具链且未加 --require），1 = 有 flow 失败，2 = 运行环境问题。
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FLOWS = [
  ['main', '主路径'],
  ['legacy', '旧入口'],
  ['narrow', '窄屏'],
  ['failure', '失败态'],
  ['light', '浅色壁纸对比度'],
  ['sessions', '会话排行'],
];

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const option = (name, fallback = '') => {
  const index = argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = argv[index + 1];
  return value && !value.startsWith('--') ? value : fallback;
};

const profile = option('profile', process.env.UI_CHECK_PROFILE || 'web');
const requireToolchain = flag('require');
const keepServer = flag('keep');
const bootTimeoutMs = Number(option('boot-timeout', '120000')) || 120000;
const only = option('only', '')
  .split(',')
  .map((name) => name.trim())
  .filter(Boolean);
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outRoot = path.resolve(option('out', path.join(HERE, '..', '..', 'ui-check-report', stamp)));

const log = (message) => console.log(`ui-check: ${message}`);

const which = (command) =>
  new Promise((resolve) => {
    const child = spawn('bash', ['-lc', `command -v ${command}`], { stdio: ['ignore', 'pipe', 'ignore'] });
    let text = '';
    child.stdout.on('data', (chunk) => { text += chunk; });
    child.on('error', () => resolve(''));
    child.on('close', (code) => resolve(code === 0 ? text.trim().split('\n')[0] : ''));
  });

const skip = (message) => {
  if (requireToolchain) {
    console.error(`ui-check: ${message}`);
    process.exit(2);
  }
  log(`SKIP — ${message}`);
  process.exit(0);
};

// 用 banner 里的 root token 换一次会话 cookie：dsh web 对 `/?token=…` 回 303 + set-cookie。
// cookie 是 HttpOnly 的签名串，只能由服务端签发，不能自己拼（名字是 dsh-auth- + base64url(sha256(host))，
// 值却是服务端签的名，所以这里必须真的请求一次并读 set-cookie）。
const mintSession = async (base, token) => {
  const response = await fetch(`${base}/?token=${encodeURIComponent(token)}`, { redirect: 'manual' });
  const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  const session = cookies.map((entry) => entry.split(';')[0]).find((entry) => entry.startsWith('dsh-auth-'));
  return session || '';
};

const dshBin = await which(process.env.UI_CHECK_DSH_BIN || 'dsh');
if (!dshBin) skip('dsh 命令不存在，UI 验收需要本机装有 DeepSeek Harness');
const uiCheckBin = process.env.UI_CHECK_BIN || (await which('ui-check'));
if (!uiCheckBin) skip('ui-check 命令不存在（~/code/project-checks/ui-check 软链到 ~/.local/bin）');

// ------------------------------------------------ 串行闸门：一台机器同时只能有一个 ego 会话
// CI 和本地 `npm run uicheck` 抢的是同一个 ego lite：第二个起来的会话拿不到标签页，
// 会在写出 report.md 之前就崩掉，看起来像断言失败（2026-12-01 首次 runner 验证时就撞过一次：
// main 之后的三个 flow 连 report.md 都没产出，只有空的 shots/）。
// 用独占锁文件把两者排成队；持有者进程已经不在的残留锁会被接管，避免杀进程后闸门永久卡死。
const lockPath = path.join(process.env.HOME || process.cwd(), '.dsh', 'cache', 'dsh-usage-peak', 'ui-check.lock');
const lockWaitMs = Number(option('lock-timeout', '900000')) || 900000;

const pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM：进程在，只是不属于当前用户，仍然算活着
    return Boolean(error && error.code === 'EPERM');
  }
};

const readLockHolder = async () => {
  try {
    return JSON.parse(await fs.readFile(lockPath, 'utf8'));
  } catch (error) {
    // 读到半截 JSON（别人正在写）或锁刚被释放：都当作「暂时不知道持有者」，下一轮重试
    return null;
  }
};

const acquireLock = async () => {
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + lockWaitMs;
  let announced = false;
  for (;;) {
    try {
      const handle = await fs.open(lockPath, 'wx');
      await handle.writeFile(
        `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), argv: process.argv.slice(2) })}\n`,
      );
      await handle.close();
      return true;
    } catch (error) {
      if (!error || error.code !== 'EEXIST') throw error;
      const holder = await readLockHolder();
      if (holder && Number.isInteger(holder.pid) && !pidAlive(holder.pid)) {
        log(`接管残留锁：pid ${holder.pid} 已不在（${holder.startedAt}）`);
        await fs.unlink(lockPath).catch(() => {});
        continue;
      }
      if (!announced) {
        log(`另一个 ui-check 正占着 ego（pid ${holder && holder.pid}），排队等待，最多 ${Math.round(lockWaitMs / 1000)}s…`);
        announced = true;
      }
      if (Date.now() > deadline) return false;
      await new Promise((resolve) => {
        setTimeout(resolve, 2000);
      });
    }
  }
};

if (!(await acquireLock())) {
  console.error(`ui-check: 等了 ${Math.round(lockWaitMs / 1000)}s 也没等到空的 ego 会话（锁 ${lockPath}）`);
  process.exit(2);
}

// exit 钩子只能跑同步代码；只删自己写的锁，别把排队者的锁一起删掉
process.on('exit', () => {
  try {
    if (JSON.parse(readFileSync(lockPath, 'utf8')).pid === process.pid) unlinkSync(lockPath);
  } catch (error) {
    // 锁已被清理，或内容不完整：都不需要再做什么
  }
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.error(`ui-check: 收到 ${signal}，释放串行锁后退出`);
    process.exit(130);
  });
}

const selected = only.length ? FLOWS.filter(([name]) => only.includes(name)) : FLOWS;
if (!selected.length) {
  console.error(`ui-check: --only ${only.join(',')} 没匹配到任何 flow（可选 ${FLOWS.map(([name]) => name).join(', ')}）`);
  process.exit(2);
}
for (const [name] of selected) {
  const file = path.join(HERE, `${name}.json`);
  if (!existsSync(file)) {
    console.error(`ui-check: flow 缺失 ${file}`);
    process.exit(2);
  }
}

log(`profile=${profile} 报告目录=${outRoot}`);

// ---------------------------------------------------------------- 起临时 DSH Web
const server = spawn(dshBin, ['--profile', profile, '--port', '0', '--no-open'], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: process.env,
});
let serverOutput = '';
let exited = null;
server.on('exit', (code, signal) => {
  exited = { code, signal };
});
const collect = (chunk) => {
  serverOutput += chunk.toString();
  if (serverOutput.length > 200_000) serverOutput = serverOutput.slice(-100_000);
};
server.stdout.on('data', collect);
server.stderr.on('data', collect);

const banner = await new Promise((resolve) => {
  const deadline = Date.now() + bootTimeoutMs;
  const timer = setInterval(() => {
    const match = serverOutput.match(/dsh web:\s+(http:\/\/127\.0\.0\.1:\d+)\/\?token=(\S+)/);
    if (match) {
      clearInterval(timer);
      resolve({ base: match[1], token: match[2] });
      return;
    }
    if (exited) {
      clearInterval(timer);
      resolve(null);
      return;
    }
    if (Date.now() > deadline) {
      clearInterval(timer);
      resolve(null);
    }
  }, 200);
});

const stopServer = async () => {
  if (keepServer || exited) return;
  server.kill('SIGTERM');
  for (let i = 0; i < 50; i += 1) {
    if (exited) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  server.kill('SIGKILL');
};

if (!banner) {
  await stopServer();
  console.error('ui-check: 没能从 dsh web 启动日志里取到地址与 token，最近输出：');
  console.error(serverOutput.split('\n').slice(-15).join('\n'));
  process.exit(2);
}

log(`DSH Web ${banner.base}（profile ${profile}）`);

const finish = async (code) => {
  if (keepServer) {
    log(`--keep：DSH Web 仍在跑，${banner.base}/?token=${banner.token}`);
    process.exit(code);
  }
  await stopServer();
  process.exit(code);
};

// ------------------------------------------------------------ 自检：插件是否真的挂上
let cookie = '';
try {
  cookie = await mintSession(banner.base, banner.token);
} catch (error) {
  console.error(`ui-check: 用 root token 换会话 cookie 失败：${error && error.message}`);
  await finish(2);
}
if (!cookie) {
  console.error('ui-check: dsh web 没有在 /?token=… 上回 set-cookie，无法自检 /data');
  await finish(2);
}
try {
  const response = await fetch(`${banner.base}/plugin/dsh-usage-peak/data?days=14`, {
    headers: { accept: 'application/json', cookie },
  });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      console.error(`ui-check: /data 返回 ${response.status}，会话 cookie 没被接受（token 已过期或端口不匹配）`);
    } else if (response.status === 404) {
      console.error(`ui-check: /data 返回 404，profile "${profile}" 没有挂载 dsh-usage-peak；先 dsh plugin --profile ${profile} add dsh-usage-peak（或 link 安装）`);
    } else {
      console.error(`ui-check: /data 返回 ${response.status}，先确认 profile "${profile}" 里 dsh-usage-peak 能正常出数`);
    }
    await finish(2);
  }
  const payload = await response.json();
  if (payload && payload.ok === false) {
    console.error(`ui-check: /data 自检失败：${payload.error || 'ok=false'}`);
    await finish(2);
  }
  log(`/data 自检 OK（version ${payload && payload.version ? payload.version : '未知'}）`);
} catch (error) {
  console.error(`ui-check: /data 自检请求失败：${error && error.message}`);
  await finish(2);
}

// ---------------------------------------------------------------- 逐条跑 flow
const bootstrap = `${banner.base}/?token=${banner.token}`;
const results = [];
for (const [name, title] of selected) {
  const flowPath = path.join(HERE, `${name}.json`);
  const outDir = path.join(outRoot, name);
  log(`▶ ${name}（${title}）`);
  const code = await new Promise((resolve) => {
    const child = spawn(
      uiCheckBin,
      ['--config', flowPath, '--out', outDir, '--base-url', banner.base, '--bootstrap', bootstrap],
      { stdio: ['ignore', 'pipe', 'pipe'], env: process.env },
    );
    const relay = (chunk) => process.stdout.write(chunk);
    child.stdout.on('data', relay);
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    child.on('error', (error) => {
      console.error(`ui-check: 无法执行 ui-check：${error.message}`);
      resolve(2);
    });
    child.on('close', resolve);
  });
  results.push({ name, title, code, report: path.join(outDir, 'report.md') });
  log(`${code === 0 ? 'PASS' : code === 1 ? 'FAIL' : 'ERROR'} ${name}`);
}

log('—— 汇总 ——');
for (const row of results) {
  log(`${row.code === 0 ? '✅' : '❌'} ${row.name}（${row.title}）${row.report}`);
}
const failed = results.filter((row) => row.code !== 0);
await finish(failed.length ? 1 : 0);
