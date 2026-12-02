/**
 * dsh-usage-peak — Host half.
 *
 * Reads the session logs (~/.dsh/sessions/<cwd>/<session>/session.v4.jsonl.zstd),
 * reconstructs every model request from its `assistant/message` usage, prices it
 * with the DeepSeek peak/valley tariff (Beijing time), and serves the result as
 * JSON for the Settings page dashboard implemented in ./client.js.
 *
 * The whale ledger (~/.dsh/.dshw-usage.json) is only used as a cross-check:
 * it knows account-level spend but not the input/cache/output split.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { CALENDAR_YEARS, OFF_DAYS, WORKDAYS, hasCalendar, yearOf } from './holidays.js';

const NS = 'dsh-usage-peak';
const REPO_URL = 'https://github.com/hseons/dsh-usage-peak';
const VERSION = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;
const ROUTE_BASE = '/plugin/dsh-usage-peak';
const SNAPSHOT_TTL_MS = 15_000;
const MAX_SNAPSHOTS = 64;
const BJ_OFFSET = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DAYS = 14;
const WINDOW_DAYS = [7, 14, 30];
// The leaderboard shows this many sessions; the rest is one "other" total so
// the rank never lies about the window: rows + other always equals the total.
const SESSION_TOP = 10;
// Turns read from a log with no session identity (or handed in by tests) land
// in one bucket, so no spend can silently fall out of the leaderboard.
const UNKNOWN_SESSION_KEY = '';
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]); // zstd frame magic, little endian

/** CNY per million tokens, [valley, peak]. */
const PRICING = [
  { id: 'flash', label: 'DeepSeek Flash', match: 'flash', hit: [0.02, 0.04], miss: [1, 2], out: [4, 8] },
  { id: 'pro', label: 'DeepSeek Pro', match: 'pro', hit: [0.15, 0.3], miss: [4.5, 9], out: [13.5, 27] },
];
const PRICING_IDS = PRICING.map((price) => price.id);
const PRICING_MAX = 1e7;

function clonePricing(table) {
  return table.map((price) => ({
    id: price.id,
    label: price.label,
    match: price.match,
    hit: [...price.hit],
    miss: [...price.miss],
    out: [...price.out],
  }));
}

/**
 * Validate a complete custom price table.
 *
 * The table must carry exactly the known model ids once each; every number is
 * CNY per million tokens and must be finite, non-negative, and bounded. We keep
 * the model labels/matchers from the built-in table so custom prices cannot
 * smuggle in arbitrary model routing.
 */
export function normalizePricing(value) {
  if (!Array.isArray(value) || value.length !== PRICING_IDS.length) return null;
  const byId = new Map();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return null;
    if (!PRICING_IDS.includes(entry.id) || byId.has(entry.id)) return null;
    const pair = (values) => {
      if (!Array.isArray(values) || values.length !== 2) return null;
      if (!values.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= PRICING_MAX)) return null;
      return [...values];
    };
    const hit = pair(entry.hit);
    const miss = pair(entry.miss);
    const out = pair(entry.out);
    if (!hit || !miss || !out) return null;
    const base = PRICING.find((price) => price.id === entry.id);
    byId.set(entry.id, { id: entry.id, label: base.label, match: base.match, hit, miss, out });
  }
  return PRICING_IDS.every((id) => byId.has(id)) ? PRICING_IDS.map((id) => byId.get(id)) : null;
}

/** Compact URL form: `flash:hitV,hitP,missV,missP,outV,outP|pro:...`. */
export function encodePricing(table) {
  const normalized = normalizePricing(table);
  if (!normalized) return '';
  return normalized
    .map((price) => `${price.id}:${[...price.hit, ...price.miss, ...price.out].join(',')}`)
    .join('|');
}

export function parsePricingParam(raw) {
  if (typeof raw !== 'string' || raw === '' || raw.length > 512) return null;
  const table = [];
  for (const part of raw.split('|')) {
    const pieces = part.split(':');
    if (pieces.length !== 2) return null;
    const id = pieces[0];
    const values = pieces[1].split(',').map((value) => (value.trim() === '' ? NaN : Number(value)));
    if (id === '' || values.length !== 6) return null;
    table.push({ id, hit: values.slice(0, 2), miss: values.slice(2, 4), out: values.slice(4, 6) });
  }
  return normalizePricing(table);
}

/** Default table plus whether the caller supplied an invalid override. */
export function resolvePricing(raw) {
  const supplied = raw !== null && raw !== undefined && raw !== '';
  const parsed = supplied ? parsePricingParam(raw) : null;
  if (parsed) return { pricing: parsed, custom: true, invalid: false };
  return { pricing: clonePricing(PRICING), custom: false, invalid: supplied };
}

export const UNKNOWN_PRICE_ID = 'other';

export function priceFor(model, pricing = PRICING) {
  const name = String(model || '').toLowerCase();
  // A bare substring test is too eager: `gemini-2.5-flash` and `gpt-5-pro` are
  // other vendors' models and would silently inherit a DeepSeek tariff. Only
  // DeepSeek's own names may match on substring; anything else has to equal the
  // alias exactly (`flash`, `pro`) to keep hand-written tables working.
  const deepseek = name.includes('deepseek');
  // Pro wins over flash when both substrings appear; iterate from the pro end.
  for (let index = pricing.length - 1; index >= 0; index -= 1) {
    const match = pricing[index].match;
    if (deepseek ? name.includes(match) : name === match) return pricing[index];
  }
  // Unrecognised model names keep the Flash rates as a best-effort estimate,
  // but land in their own bucket: folding them into Flash would silently claim
  // a precision we do not have and hide third-party models from the table.
  const base = pricing[0] || PRICING[0];
  return { ...base, id: UNKNOWN_PRICE_ID, label: 'Other', fallback: true };
}

export function bjDate(ts) {
  return new Date(ts + BJ_OFFSET);
}

export function dayKey(ts) {
  return bjDate(ts).toISOString().slice(0, 10);
}

/**
 * Peak = Beijing Mon-Fri 09:00-12:00 and 14:00-18:00; everything else is valley
 * (half price). Public holidays are valley all day, makeup workdays (including
 * a Saturday/Sunday) follow the weekday windows.
 */
export function isPeakAt(ts) {
  const key = dayKey(ts);
  if (OFF_DAYS.has(key)) return false;
  const d = bjDate(ts);
  const dow = d.getUTCDay();
  const weekend = dow === 0 || dow === 6;
  if (weekend && !WORKDAYS.has(key)) return false;
  const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
  return (minutes >= 540 && minutes < 720) || (minutes >= 840 && minutes < 1080);
}

/** Holiday context for a timestamp: public holiday name or makeup workday. */
export function holidayAt(ts) {
  const key = dayKey(ts);
  return {
    day: key,
    holiday: OFF_DAYS.get(key) || null,
    makeup: WORKDAYS.get(key) || null,
  };
}

/**
 * Next tariff switch after `ts`, with the status it switches into.
 *
 * The horizon is 32 days: the longest shipped break (Spring Festival, 9 off
 * days) plus the surrounding makeup workdays still has to reach the next
 * ordinary working day. A 9-day horizon used to fall off the end of Spring
 * Festival and invent a switch one hour later.
 */
export function nextSwitch(ts) {
  const d = bjDate(ts);
  const y = d.getUTCFullYear();
  const mo = d.getUTCMonth();
  const da = d.getUTCDate();
  for (let k = 0; k < 32; k += 1) {
    const probe = new Date(Date.UTC(y, mo, da + k));
    const key = probe.toISOString().slice(0, 10);
    if (OFF_DAYS.has(key)) continue;
    const dow = probe.getUTCDay();
    if ((dow === 0 || dow === 6) && !WORKDAYS.has(key)) continue;
    for (const hour of [9, 12, 14, 18]) {
      const at = Date.UTC(probe.getUTCFullYear(), probe.getUTCMonth(), probe.getUTCDate(), hour, 0, 0) - BJ_OFFSET;
      if (at > ts) return { at, status: hour === 9 || hour === 14 ? 'peak' : 'valley' };
    }
  }
  // Defensive only: no shipped calendar has a month without a working day.
  const nextMorning = Date.UTC(y, mo, da + 1, 9, 0, 0) - BJ_OFFSET;
  return nextMorning > ts ? { at: nextMorning, status: 'peak' } : { at: ts + 3600_000, status: 'valley' };
}

/* ------------------------------------------------------------------ */
/* Session log decoding                                                */
/* ------------------------------------------------------------------ */

/**
 * Session logs are concatenated zstd frames; Node's zstd entry points stop after
 * the first frame. Split on the frame magic and stitch the frames back together.
 */
export function decodeSessionFile(file) {
  const buf = fs.readFileSync(file);
  const starts = [];
  let cursor = 0;
  for (;;) {
    const at = buf.indexOf(MAGIC, cursor);
    if (at < 0) break;
    starts.push(at);
    cursor = at + 4;
  }
  if (starts.length === 0) return buf.toString('utf8');
  const chunks = [];
  let index = 0;
  while (index < starts.length) {
    let accepted;
    for (let end = index + 1; end <= starts.length; end += 1) {
      const stop = end < starts.length ? starts[end] : buf.length;
      try {
        accepted = { data: zlib.zstdDecompressSync(buf.subarray(starts[index], stop)), next: end };
        break;
      } catch {
        /* a magic-looking byte inside a frame: keep growing the slice */
      }
    }
    if (!accepted) {
      index += 1;
      continue;
    }
    chunks.push(accepted.data);
    index = accepted.next;
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Session header: reads `cwd` plus the session identity from the first
 * `type:"session"` record. Nothing here comes from message bodies: `id` is the
 * log's own name and `createdAt` is a number on the header line.
 */
export function parseSessionMeta(text) {
  const head = String(text || '').slice(0, 8192);
  for (const line of head.split('\n')) {
    if (!line.includes('"session"')) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (record && record.type === 'session') {
      return {
        cwd: typeof record.cwd === 'string' && record.cwd.trim() ? record.cwd : null,
        id: typeof record.id === 'string' && record.id.trim() ? record.id.trim() : null,
        createdAt: Number.isFinite(record.createdAt) ? record.createdAt : null,
      };
    }
  }
  return { cwd: null, id: null, createdAt: null };
}

/**
 * Identity of one session log for the per-session leaderboard.
 *
 * The key is the log's location (`<workspace>/<session dir>`) and nothing else,
 * so it stays stable across rescans, never contains message text, and cannot be
 * confused with another workspace's session of the same name.
 */
export function sessionIdentity(workspaceName, sessionDirName, meta) {
  const workspace = String(workspaceName || '');
  const dir = String(sessionDirName || '');
  return {
    key: `${workspace}/${dir}`,
    workspace,
    id: (meta && typeof meta.id === 'string' && meta.id) || dir,
    createdAt: meta && Number.isFinite(meta.createdAt) ? meta.createdAt : null,
  };
}

/**
 * Project identity for a session directory.
 *
 * The session log's absolute `cwd` is authoritative. Older/foreign logs without
 * a header fall back to the workspace directory slug, which hex-escapes some
 * bytes (`~5FAE~`); decode what we can and use the path as the display name.
 */
export function projectInfo(cwd, dirName) {
  if (typeof cwd === 'string' && cwd.trim()) {
    const clean = cwd.trim().replace(/[\\/]+$/, '') || cwd.trim();
    return { key: clean, name: path.basename(clean) || clean, path: clean };
  }
  const body = String(dirName || '').replace(/^--|--$/g, '');
  const decoded = body
    .replace(/~([0-9a-fA-F]{4})~/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .split('-')
    .filter(Boolean)
    .join('/');
  const label = decoded || String(dirName || 'unknown');
  return {
    key: `slug:${dirName || 'unknown'}`,
    name: label,
    path: label.startsWith('/') ? label : `/${label}`,
  };
}

/** One turn per billed model request: { t, model, input, cache, output }. */
export function parseSessionTurns(text, project) {
  const turns = [];
  for (const line of text.split('\n')) {
    if (line.length < 2) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (record.type !== 'assistant/message') continue;
    const usage = record.data && record.data.usage;
    if (!usage) continue;
    const model = (record.data.message && record.data.message.source && record.data.message.source.model) || 'unknown';
    // Bill by request start, not completion: the first streamed chunk is emitted
    // when the provider starts answering, while record.time is the final chunk.
    let startedAt = null;
    if (Array.isArray(record.data.stream)) {
      for (const chunk of record.data.stream) {
        if (chunk && typeof chunk.time === 'number' && (startedAt === null || chunk.time < startedAt)) startedAt = chunk.time;
      }
    }
    const turn = {
      t: startedAt === null ? record.time : startedAt,
      model,
      input: usage.inputTokens || 0,
      cache: usage.cacheReadTokens || 0,
      output: usage.outputTokens || 0,
    };
    if (project) turn.project = project;
    turns.push(turn);
  }
  return turns;
}

/* ------------------------------------------------------------------ */
/* Aggregation                                                         */
/* ------------------------------------------------------------------ */

const snapshotCache = new Map(); // [window days, exact project key] -> { builtAt, payload }

/* ------------------------------------------------------------------ */
/* Scan index                                                          */
/* ------------------------------------------------------------------ */

// A cold process would otherwise re-decode every session file: 148 files cost
// ~2.2 s on this machine and the log only grows. The index keeps the parsed
// rows per file keyed by (mtime, size); unchanged files are reused without
// touching zstd. Read/write failures fall back to a full scan — a stale cache
// must never turn into missing data.
// Bumped to 3 when rows gained the owning session identity (stored once per
// file: a session log belongs to exactly one session, so per-row copies would
// only bloat the index). A v2 index is rejected and rebuilt by a full scan.
const INDEX_VERSION = 3;
const INDEX_MAX_BYTES = 20 * 1024 * 1024;
// Rows older than this are dropped from the index; the widest window is 30 days.
const INDEX_RETENTION_MS = 35 * DAY_MS;

let indexHome = null;
let indexLoaded = false;
let indexSource = 'miss'; // how the current process obtained the index
const fileIndex = new Map(); // absolute file -> { mtimeMs, size, project, rows }
let lastScan = null;

export function indexFilePath() {
  return path.join(os.homedir(), '.dsh', 'cache', 'dsh-usage-peak', 'index.json');
}

export function getScanStats() {
  return lastScan;
}

function resetIndexFor(home) {
  if (indexHome === home) return;
  indexHome = home;
  indexLoaded = false;
  indexSource = 'miss';
  fileIndex.clear();
}

function cleanProject(value) {
  if (!value || typeof value !== 'object') return null;
  if (typeof value.key !== 'string') return null;
  return { key: value.key, name: String(value.name ?? ''), path: String(value.path ?? '') };
}

// Session identity lives on the file entry, not on every row.
function cleanSession(value) {
  if (!value || typeof value !== 'object') return null;
  if (typeof value.key !== 'string' || value.key === '') return null;
  return {
    key: value.key,
    workspace: String(value.workspace ?? ''),
    id: String(value.id ?? ''),
    createdAt: Number.isFinite(value.createdAt) ? value.createdAt : null,
  };
}

// A row is [startedAt, model, inputTokens, cacheReadTokens, outputTokens].
function isRow(row) {
  return (
    Array.isArray(row) &&
    row.length === 5 &&
    Number.isFinite(row[0]) &&
    typeof row[1] === 'string' &&
    Number.isFinite(row[2]) &&
    Number.isFinite(row[3]) &&
    Number.isFinite(row[4])
  );
}

function loadIndex() {
  indexLoaded = true;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(indexFilePath(), 'utf8'));
  } catch (error) {
    indexSource = error && error.code === 'ENOENT' ? 'miss' : 'corrupt';
    return;
  }
  // A version bump is an expected upgrade, not damage: rebuild silently.
  if (raw && raw.v !== INDEX_VERSION) {
    indexSource = 'stale';
    return;
  }
  if (!raw || !raw.files || typeof raw.files !== 'object') {
    indexSource = 'corrupt';
    return;
  }
  for (const [file, entry] of Object.entries(raw.files)) {
    if (!entry || !Array.isArray(entry.rows)) continue;
    fileIndex.set(file, {
      mtimeMs: Number(entry.mtimeMs),
      size: Number(entry.size),
      project: cleanProject(entry.project),
      session: cleanSession(entry.session),
      rows: entry.rows.filter(isRow),
    });
  }
  indexSource = 'hit';
}

function serializeIndex(now) {
  const files = {};
  for (const [file, entry] of fileIndex) {
    files[file] = { mtimeMs: entry.mtimeMs, size: entry.size, project: entry.project, session: entry.session, rows: entry.rows };
  }
  return JSON.stringify({ v: INDEX_VERSION, savedAt: now, files });
}

function writeIndex(now) {
  try {
    let body = serializeIndex(now);
    // Keep the file bounded: drop empty and then the least recently written
    // entries until it fits. Never let the index become the disk hog.
    while (Buffer.byteLength(body) > INDEX_MAX_BYTES) {
      const candidates = [...fileIndex]
        .filter(([, entry]) => entry.rows.length > 0)
        .sort((a, b) => a[1].mtimeMs - b[1].mtimeMs);
      if (!candidates.length) break;
      const drop = Math.max(1, Math.ceil(candidates.length / 4));
      for (const [file] of candidates.slice(0, drop)) fileIndex.delete(file);
      body = serializeIndex(now);
    }
    const target = indexFilePath();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temporary = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, body, 'utf8');
    fs.renameSync(temporary, target);
    return true;
  } catch {
    return false;
  }
}

export function normalizeDays(value) {
  const days = Number(value);
  return WINDOW_DAYS.includes(days) ? days : DEFAULT_DAYS;
}

export function collectTurns(options = {}) {
  const home = os.homedir();
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const started = Date.now();
  resetIndexFor(home);
  if (!indexLoaded) loadIndex();
  const source = indexSource; // what this run actually read from disk

  const root = path.join(home, '.dsh', 'sessions');
  const turns = [];
  const seen = new Set();
  let parsed = 0;
  let reused = 0;
  let failed = 0;
  let pruned = 0;
  let dropped = 0;

  const harvest = (entry) => {
    if (!entry.rows.length) return;
    const kept = [];
    for (const row of entry.rows) {
      if (row[0] < now - INDEX_RETENTION_MS) {
        pruned += 1;
        continue;
      }
      kept.push(row);
      const turn = { t: row[0], model: row[1], input: row[2], cache: row[3], output: row[4] };
      if (entry.project) turn.project = entry.project;
      if (entry.session) turn.session = entry.session;
      turns.push(turn);
    }
    if (kept.length !== entry.rows.length) entry.rows = kept;
  };

  let workspaceDirs = [];
  try {
    workspaceDirs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    workspaceDirs = [];
  }
  for (const workspace of workspaceDirs) {
    if (!workspace.isDirectory()) continue;
    const workspacePath = path.join(root, workspace.name);
    let sessions;
    try {
      sessions = fs.readdirSync(workspacePath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const session of sessions) {
      if (!session.isDirectory()) continue;
      const file = path.join(workspacePath, session.name, 'session.v4.jsonl.zstd');
      let stat;
      try {
        stat = fs.statSync(file);
      } catch {
        continue;
      }
      seen.add(file);
      const cached = fileIndex.get(file);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        reused += 1;
        harvest(cached);
        continue;
      }
      try {
        const text = decodeSessionFile(file);
        const meta = parseSessionMeta(text);
        const project = projectInfo(meta.cwd, workspace.name);
        const identity = sessionIdentity(workspace.name, session.name, meta);
        const rows = parseSessionTurns(text, project).map((turn) => [
          turn.t,
          turn.model,
          turn.input,
          turn.cache,
          turn.output,
        ]);
        const entry = { mtimeMs: stat.mtimeMs, size: stat.size, project, session: identity, rows };
        fileIndex.set(file, entry);
        parsed += 1;
        harvest(entry);
      } catch {
        // A half-written or unreadable file is retried on the next scan.
        failed += 1;
      }
    }
  }
  for (const file of [...fileIndex.keys()]) {
    if (seen.has(file)) continue;
    fileIndex.delete(file);
    dropped += 1;
  }

  const dirty = parsed > 0 || pruned > 0 || dropped > 0 || indexSource !== 'hit';
  const wrote = dirty ? writeIndex(now) : false;
  // The in-memory index is now authoritative for this process; keep reporting
  // the load outcome that produced this scan's numbers.
  if (wrote) indexSource = 'hit';
  lastScan = {
    files: seen.size,
    parsed,
    reused,
    failed,
    pruned,
    dropped,
    ms: Date.now() - started,
    index: source,
    indexFile: indexFilePath(),
    wrote,
  };
  return turns;
}

export function emptyDay(day) {
  const hours = [];
  for (let hour = 0; hour < 24; hour += 1)
    hours.push({ hour, cost: 0, calls: 0, inputTokens: 0, cacheTokens: 0, outputTokens: 0 });
  return {
    day,
    calls: 0,
    inputTokens: 0,
    cacheTokens: 0,
    outputTokens: 0,
    cost: 0,
    costCache: 0,
    costMiss: 0,
    costOut: 0,
    // Cached tokens billed at the hit rate instead of the miss rate.
    cacheSaved: 0,
    peakCost: 0,
    valleyCost: 0,
    // What the peak-time tokens would have cost at that model's valley rates.
    peakAtValleyCost: 0,
    hours,
    models: {},
    firstAt: 0,
    lastAt: 0,
  };
}

/**
 * Price one turn.
 *
 * Peak is decided by the request start time, and `valleyCost` prices the same
 * tokens at that model's valley rate — the difference is what moving the work
 * would save. `saved` is the cache discount: hit price instead of miss price.
 */
export function pricedTurn(turn, pricing = PRICING) {
  const price = priceFor(turn.model, pricing);
  const peak = isPeakAt(turn.t);
  const offset = peak ? 1 : 0;
  const costCache = (turn.cache / 1e6) * price.hit[offset];
  const costMiss = (turn.input / 1e6) * price.miss[offset];
  const costOut = (turn.output / 1e6) * price.out[offset];
  const valleyCost =
    (turn.cache / 1e6) * price.hit[0] + (turn.input / 1e6) * price.miss[0] + (turn.output / 1e6) * price.out[0];
  return {
    price,
    peak,
    costCache,
    costMiss,
    costOut,
    cost: costCache + costMiss + costOut,
    valleyCost,
    saved: (turn.cache / 1e6) * (price.miss[offset] - price.hit[offset]),
    tokens: turn.input + turn.cache + turn.output,
    unknown: price.fallback === true,
  };
}

export function addTurn(day, turn, pricing = PRICING) {
  return applyPriced(day, turn, pricedTurn(turn, pricing));
}

/** Fold an already priced turn into a day bucket. */
export function applyPriced(day, turn, priced) {
  const peak = priced.peak;
  const costCache = priced.costCache;
  const costMiss = priced.costMiss;
  const costOut = priced.costOut;
  const cost = priced.cost;

  day.calls += 1;
  day.inputTokens += turn.input;
  day.cacheTokens += turn.cache;
  day.outputTokens += turn.output;
  day.cost += cost;
  day.costCache += costCache;
  day.costMiss += costMiss;
  day.costOut += costOut;
  day.cacheSaved += priced.saved;
  if (peak) {
    day.peakCost += cost;
    day.peakAtValleyCost += priced.valleyCost;
  } else {
    day.valleyCost += cost;
  }
  if (!day.firstAt || turn.t < day.firstAt) day.firstAt = turn.t;
  if (turn.t > day.lastAt) day.lastAt = turn.t;

  const hour = bjDate(turn.t).getUTCHours();
  const bucket = day.hours[hour];
  bucket.cost += cost;
  bucket.calls += 1;
  bucket.inputTokens += turn.input;
  bucket.cacheTokens += turn.cache;
  bucket.outputTokens += turn.output;

  const modelKey = priced.price.id;
  const slot = day.models[modelKey] || (day.models[modelKey] = { calls: 0, cost: 0, tokens: 0 });
  slot.calls += 1;
  slot.cost += priced.cost;
  slot.tokens += turn.input + turn.cache + turn.output;

  return { cost: priced.cost, peak, tokens: turn.input + turn.cache + turn.output, unknown: priced.unknown };
}

export function readLedger() {
  const file = path.join(os.homedir(), '.dsh', '.dshw-usage.json');
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      file,
      ok: true,
      date: raw.date,
      todayUsage: typeof raw.todayUsage === 'number' ? raw.todayUsage : null,
      balance: typeof raw.lastBalance === 'number' ? raw.lastBalance : null,
      dayStart: typeof raw.dayStart === 'number' ? raw.dayStart : null,
      history: raw.history && typeof raw.history === 'object' ? raw.history : {},
      updatedAt: fs.statSync(file).mtimeMs,
    };
  } catch {
    return { file, ok: false, history: {} };
  }
}

export function shapeDay(day) {
  const tokens = day.inputTokens + day.cacheTokens + day.outputTokens;
  const billable = day.cacheTokens + day.inputTokens;
  return {
    day: day.day,
    calls: day.calls,
    tokens,
    inputTokens: day.inputTokens,
    cacheTokens: day.cacheTokens,
    outputTokens: day.outputTokens,
    cost: round(day.cost),
    costCache: round(day.costCache),
    costMiss: round(day.costMiss),
    costOut: round(day.costOut),
    cacheSaved: round(day.cacheSaved),
    peakCost: round(day.peakCost),
    valleyCost: round(day.valleyCost),
    // How much the peak-time tokens would save at valley rates (can be negative
    // when a custom tariff makes peak cheaper than valley).
    savingIfValley: round(day.peakCost - day.peakAtValleyCost),
    peakShare: day.cost > 0 ? day.peakCost / day.cost : 0,
    holiday: OFF_DAYS.get(day.day) || null,
    hitRate: billable > 0 ? day.cacheTokens / billable : 0,
    avgTokens: day.calls > 0 ? Math.round(tokens / day.calls) : 0,
    firstAt: day.firstAt,
    lastAt: day.lastAt,
    models: day.models,
  };
}

export function round(value) {
  return Math.round(value * 10000) / 10000;
}

export function hoursOf(day) {
  const midnight = Date.parse(`${day.day}T00:00:00Z`) - BJ_OFFSET;
  return day.hours.map((bucket) => {
    const billable = bucket.inputTokens + bucket.cacheTokens;
    return {
      hour: bucket.hour,
      cost: round(bucket.cost),
      calls: bucket.calls,
      peak: isPeakAt(midnight + bucket.hour * 3600_000),
      tokens: bucket.inputTokens + bucket.cacheTokens + bucket.outputTokens,
      hitRate: billable > 0 ? bucket.cacheTokens / billable : 0,
    };
  });
}

/** Calendar years touched by the window that have no holiday data yet. */
function missingCalendarYears(window) {
  const years = new Set();
  for (const entry of window) {
    const year = yearOf(entry.day);
    if (!hasCalendar(year)) years.add(year);
  }
  return years.size > 0 ? [{ code: 'calendar-missing', years: [...years] }] : [];
}

export const RUNWAY_WARN_DAYS = 7;
export const RUNWAY_LOW_DAYS = 3;

/** How many days the current balance lasts at the recent daily burn rate. */
export function walletSummary(balance, avgPerDay) {
  const hasBalance = typeof balance === 'number' && Number.isFinite(balance);
  const perDay = typeof avgPerDay === 'number' && Number.isFinite(avgPerDay) && avgPerDay > 0 ? avgPerDay : 0;
  const runwayDays = hasBalance && perDay > 0 ? Math.max(0, balance / perDay) : null;
  const level =
    runwayDays === null ? 'unknown' : runwayDays < RUNWAY_LOW_DAYS ? 'low' : runwayDays < RUNWAY_WARN_DAYS ? 'warn' : 'ok';
  return {
    balance: hasBalance ? round(balance) : null,
    avgPerDay: round(perDay),
    runwayDays: runwayDays === null ? null : round(runwayDays),
    level,
  };
}

/**
 * Pure aggregation over decoded turns.
 *
 * The window is a contiguous calendar range ending today (Beijing): days
 * without any request are zero-filled so the chart keeps all its columns and
 * "last N days" means the same thing everywhere.
 */
export function aggregateTurns(turns, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const days = normalizeDays(options.days);
  const pricing = Array.isArray(options.pricing) ? normalizePricing(options.pricing) || PRICING : PRICING;
  // Keys are opaque identities: do not trim, prefix-match, or URL-decode here.
  // URLSearchParams already performs the single required HTTP decoding pass.
  const projectKey = typeof options.project === 'string' && options.project !== '' ? options.project : null;
  // Share always reads against the whole window, even while drilling into one
  // project, so the table never shows a meaningless 100% for the selected row.
  const shareBase =
    typeof options.shareBase === 'number' && Number.isFinite(options.shareBase) && options.shareBase > 0
      ? options.shareBase
      : null;
  if (projectKey !== null) {
    const global = aggregateTurns(turns, { now, days, pricing });
    const filtered = aggregateTurns((turns || []).filter((turn) => turn?.project?.key === projectKey), {
      now,
      days,
      pricing,
      shareBase: global.attributedCost,
    });
    const known = global.projects.find((project) => project.key === projectKey);
    const selectedProject = known
      ? { key: known.key, name: known.name, path: known.path }
      : { key: projectKey, name: path.basename(projectKey) || projectKey, path: projectKey };
    return { ...filtered, selectedProject, projectOptions: global.projects };
  }
  const byDay = new Map();
  const byProject = new Map();
  const bySession = new Map();
  const unknownModels = new Set();
  const firstKey = dayKey(now - (days - 1) * DAY_MS);
  const todayKey = dayKey(now);
  // Month-to-date is deliberately wider than the window: on the 30th a 7-day
  // window starts well after the 1st, so reading the month off `window` would
  // silently under-count. Forecasts only ever divide by fully elapsed days.
  const monthKey = todayKey.slice(0, 7);
  const monthStartKey = `${monthKey}-01`;
  const [monthYear, monthNumber] = monthKey.split('-').map(Number);
  const monthDays = new Date(Date.UTC(monthYear, monthNumber, 0)).getUTCDate();
  const yesterdayKey = dayKey(now - DAY_MS);
  const monthDoneTo = yesterdayKey.slice(0, 7) === monthKey ? yesterdayKey : null;
  const doneDays = monthDoneTo === null ? 0 : Number(monthDoneTo.slice(8, 10));
  const prevFromKey = dayKey(now - 13 * DAY_MS);
  const prevToKey = dayKey(now - 7 * DAY_MS);
  let attributedCost = 0;
  let monthCost = 0;
  let monthCalls = 0;
  let monthDoneCost = 0;
  let monthDoneCalls = 0;
  let prevCost = 0;
  let prevCalls = 0;

  for (const turn of turns || []) {
    if (!turn || !Number.isFinite(turn.t)) continue;
    const key = dayKey(turn.t);
    const priced = pricedTurn(turn, pricing);
    if (key >= monthStartKey && key <= todayKey) {
      monthCost += priced.cost;
      monthCalls += 1;
      if (monthDoneTo !== null && key <= monthDoneTo) {
        monthDoneCost += priced.cost;
        monthDoneCalls += 1;
      }
    }
    if (key >= prevFromKey && key <= prevToKey) {
      prevCost += priced.cost;
      prevCalls += 1;
    }
    if (key < firstKey || key > todayKey) continue;
    let day = byDay.get(key);
    if (!day) {
      day = emptyDay(key);
      byDay.set(key, day);
    }
    applyPriced(day, turn, priced);
    if (priced.unknown) unknownModels.add(turn.model || 'unknown');
    if (turn.project && turn.project.key) {
      let project = byProject.get(turn.project.key);
      if (!project) {
        project = {
          key: turn.project.key,
          name: turn.project.name,
          path: turn.project.path,
          calls: 0,
          cost: 0,
          peakCost: 0,
          tokens: 0,
        };
        byProject.set(turn.project.key, project);
      }
      project.calls += 1;
      project.cost += priced.cost;
      project.tokens += priced.tokens;
      if (priced.peak) project.peakCost += priced.cost;
      attributedCost += priced.cost;
    }

    // Per-session leaderboard: identity is the log path, never message content.
    const identity = turn.session && typeof turn.session.key === 'string' && turn.session.key !== '' ? turn.session : null;
    const sessionKey = identity ? identity.key : UNKNOWN_SESSION_KEY;
    let session = bySession.get(sessionKey);
    if (!session) {
      session = {
        key: sessionKey,
        workspace: identity ? String(identity.workspace || '') : '',
        id: identity ? String(identity.id || '') : '',
        createdAt: identity && Number.isFinite(identity.createdAt) ? identity.createdAt : null,
        project: turn.project && turn.project.key
          ? { key: turn.project.key, name: turn.project.name, path: turn.project.path }
          : null,
        calls: 0,
        cost: 0,
        tokens: 0,
        firstAt: 0,
        lastAt: 0,
        models: {},
      };
      bySession.set(sessionKey, session);
    }
    if (!session.project && turn.project && turn.project.key) {
      session.project = { key: turn.project.key, name: turn.project.name, path: turn.project.path };
    }
    session.calls += 1;
    session.cost += priced.cost;
    session.tokens += priced.tokens;
    if (!session.firstAt || turn.t < session.firstAt) session.firstAt = turn.t;
    if (turn.t > session.lastAt) session.lastAt = turn.t;
    const modelId = priced.price.id;
    const modelSlot =
      session.models[modelId] ||
      (session.models[modelId] = {
        id: modelId,
        label: priced.price.label,
        estimated: priced.unknown,
        calls: 0,
        cost: 0,
        tokens: 0,
      });
    modelSlot.calls += 1;
    modelSlot.cost += priced.cost;
    modelSlot.tokens += priced.tokens;
  }

  const window = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const key = dayKey(now - offset * DAY_MS);
    const day = byDay.get(key) || emptyDay(key);
    const shaped = shapeDay(day);
    shaped.hours = hoursOf(day);
    window.push(shaped);
  }

  const today = window[window.length - 1];
  const week = window.slice(-7).reduce(
    (acc, entry) => ({
      cost: acc.cost + entry.cost,
      calls: acc.calls + entry.calls,
      tokens: acc.tokens + entry.tokens,
      peakCost: acc.peakCost + entry.peakCost,
      costCache: acc.costCache + entry.costCache,
      costMiss: acc.costMiss + entry.costMiss,
      costOut: acc.costOut + entry.costOut,
      cacheSaved: acc.cacheSaved + entry.cacheSaved,
      savingIfValley: acc.savingIfValley + entry.savingIfValley,
      days: acc.days + 1,
    }),
    {
      cost: 0,
      calls: 0,
      tokens: 0,
      peakCost: 0,
      costCache: 0,
      costMiss: 0,
      costOut: 0,
      cacheSaved: 0,
      savingIfValley: 0,
      days: 0,
    },
  );

  const models = pricing.map((price) => {
    let calls = 0;
    let cost = 0;
    let tokens = 0;
    for (const entry of window) {
      const slot = entry.models[price.id];
      if (!slot) continue;
      calls += slot.calls;
      cost += slot.cost;
      tokens += slot.tokens;
    }
    return { id: price.id, label: price.label, calls, cost: round(cost), tokens };
  });

  // Third-party / renamed models: their own row, flagged as an estimate so the
  // total never reads as if those calls were DeepSeek Flash.
  const otherSlots = window.map((entry) => entry.models[UNKNOWN_PRICE_ID]).filter(Boolean);
  if (otherSlots.length > 0) {
    models.push({
      id: UNKNOWN_PRICE_ID,
      label: 'Other',
      calls: otherSlots.reduce((sum, slot) => sum + slot.calls, 0),
      cost: round(otherSlots.reduce((sum, slot) => sum + slot.cost, 0)),
      tokens: otherSlots.reduce((sum, slot) => sum + slot.tokens, 0),
      estimated: true,
    });
  }

  const shareTotal = shareBase !== null ? shareBase : attributedCost;
  const projects = [...byProject.values()]
    .map((project) => ({
      ...project,
      cost: round(project.cost),
      peakCost: round(project.peakCost),
      share: round(shareTotal > 0 ? project.cost / shareTotal : 0),
    }))
    .sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name));

  // Leaderboard rows are the top sessions by spend; `total` covers every
  // session in the window so `rows + other` reconciles with the window total.
  const sessionsAll = [...bySession.values()].sort(
    (a, b) => b.cost - a.cost || b.lastAt - a.lastAt || a.key.localeCompare(b.key),
  );
  const sessionTotal = sessionsAll.reduce((sum, session) => sum + session.cost, 0);
  const ranked = sessionsAll.slice(0, SESSION_TOP).map((session) => ({
    key: session.key,
    workspace: session.workspace,
    id: session.id,
    createdAt: session.createdAt,
    project: session.project,
    calls: session.calls,
    tokens: session.tokens,
    cost: round(session.cost),
    firstAt: session.firstAt,
    lastAt: session.lastAt,
    models: Object.values(session.models)
      .map((model) => ({ ...model, cost: round(model.cost) }))
      .sort((a, b) => b.cost - a.cost || a.id.localeCompare(b.id)),
  }));
  const shownCost = ranked.reduce((sum, session) => sum + session.cost, 0);
  const rest = sessionsAll.slice(SESSION_TOP);
  const sessions = {
    count: sessionsAll.length,
    total: round(sessionTotal),
    // Signed residual (not clamped): if rounding ever pushed the top rows past
    // the total, a negative "other" would surface the drift instead of hiding it.
    otherCost: round(sessionTotal - shownCost),
    otherCalls: rest.reduce((sum, session) => sum + session.calls, 0),
    otherTokens: rest.reduce((sum, session) => sum + session.tokens, 0),
    rows: ranked,
  };

  return {
    windowDays: days,
    today,
    hours: today ? today.hours : [],
    window,
    projects,
    sessions,
    attributedCost: round(attributedCost),
    selectedProject: null,
    projectOptions: projects,
    week: {
      cost: round(week.cost),
      calls: week.calls,
      tokens: week.tokens,
      peakCost: round(week.peakCost),
      costCache: round(week.costCache),
      costMiss: round(week.costMiss),
      costOut: round(week.costOut),
      cacheSaved: round(week.cacheSaved),
      savingIfValley: round(week.savingIfValley),
      peakShare: week.cost > 0 ? week.peakCost / week.cost : 0,
      avgPerDay: week.days > 0 ? round(week.cost / week.days) : 0,
      avgTokensPerCall: week.calls > 0 ? Math.round(week.tokens / week.calls) : 0,
    },
    month: {
      key: monthKey,
      days: monthDays,
      doneDays,
      calls: monthCalls,
      cost: round(monthCost),
      doneCost: round(monthDoneCost),
      // Nothing observed is not the same as nothing spent: with no complete day
      // of traffic there is no rate, so both fields stay null instead of ¥0.
      avgPerDay: doneDays > 0 && monthDoneCalls > 0 ? round(monthDoneCost / doneDays) : null,
      // Straight-line projection from fully elapsed days only: including today
      // would drag the estimate down every morning and up every night.
      forecast:
        doneDays > 0 && monthDoneCalls > 0 ? round((monthDoneCost / doneDays) * monthDays) : null,
    },
    weekCompare: {
      cost: round(week.cost),
      previousCost: round(prevCost),
      deltaPercent: prevCost > 0 ? round((week.cost - prevCost) / prevCost) : null,
      calls: week.calls,
      previousCalls: prevCalls,
    },
    models,
    warnings: [
      ...(unknownModels.size > 0 ? [{ code: 'unknown-model', models: [...unknownModels] }] : []),
      ...missingCalendarYears(window),
    ],
  };
}

export function buildSnapshot(options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const days = normalizeDays(options.days);
  const project = typeof options.project === 'string' && options.project !== '' ? options.project : null;
  const resolved = resolvePricing(options.pricing);
  const pricing = resolved.pricing;
  const pricingKey = resolved.custom ? encodePricing(pricing) : '';
  const cacheKey = JSON.stringify([days, project, pricingKey]);
  const cached = snapshotCache.get(cacheKey);
  if (cached && !options.fresh && now >= cached.builtAt && now - cached.builtAt < SNAPSHOT_TTL_MS) return cached.payload;

  const turns = collectTurns({ now });
  const global = aggregateTurns(turns, { now, days, pricing });
  // Reuse the already-built directory rather than aggregating all projects twice.
  const selected = project === null ? null : global.projects.find((entry) => entry.key === project);
  const selectedProject = project === null ? null : selected
    ? { key: selected.key, name: selected.name, path: selected.path }
    : { key: project, name: path.basename(project) || project, path: project };
  const agg = project === null
    ? global
    : aggregateTurns(turns.filter((turn) => turn.project?.key === project), {
        now,
        days,
        pricing,
        shareBase: global.attributedCost,
      });
  const ledger = readLedger();
  if (ledger.ok) {
    // The external ledger is written by another tool, so it can lag behind the
    // session log. Say so instead of showing a confident ¥0 next to real spend.
    const ledgerDay = dayKey(now);
    const ledgerAge = now - ledger.updatedAt;
    const dateMismatch = typeof ledger.date === 'string' && ledger.date !== ledgerDay;
    const zeroToday = !dateMismatch && Number(ledger.todayUsage || 0) === 0 && agg.today.cost > 0;
    const staleFile = !dateMismatch && !zeroToday && Number.isFinite(ledgerAge) && ledgerAge > DAY_MS;
    ledger.stale = Boolean(dateMismatch || zeroToday || staleFile);
    ledger.staleReason = dateMismatch ? 'date-mismatch' : zeroToday ? 'zero-today' : staleFile ? 'stale-file' : null;
  }
  // Ledger values are account-level, not attributable to an individual project.
  if (ledger.ok && project === null) {
    for (const entry of agg.window) {
      const booked = ledger.history && ledger.history[entry.day];
      entry.ledger = typeof booked === 'number' ? round(booked) : null;
    }
  }

  const switchPoint = nextSwitch(now);
  const peakNow = isPeakAt(now);
  const todayContext = holidayAt(now);
  const currentPrice = pricing[0];

  const payload = {
    ok: true,
    generatedAt: now,
    tz: 'Asia/Shanghai',
    version: VERSION,
    repo: REPO_URL,
    calendar: { years: CALENDAR_YEARS, holidays: OFF_DAYS.size, workdays: WORKDAYS.size },
    windowDays: days,
    now: {
      ts: now,
      day: dayKey(now),
      peak: peakNow,
      holiday: todayContext.holiday,
      makeup: todayContext.makeup,
      hour: bjDate(now).getUTCHours(),
      minutesIntoHour: bjDate(now).getUTCMinutes(),
      nextAt: switchPoint.at,
      nextStatus: switchPoint.status,
      price: {
        hit: currentPrice.hit[peakNow ? 1 : 0],
        miss: currentPrice.miss[peakNow ? 1 : 0],
        out: currentPrice.out[peakNow ? 1 : 0],
      },
    },
    today: agg.today,
    hours: agg.hours,
    days: agg.window,
    projects: agg.projects,
    sessions: agg.sessions,
    selectedProject,
    projectOptions: global.projects,
    globalTodayCost: global.today.cost,
    week: agg.week,
    month: agg.month,
    weekCompare: agg.weekCompare,
    scan: lastScan,
    wallet: walletSummary(ledger.ok ? ledger.balance : null, global.week.avgPerDay),
    models: agg.models,
    pricing: pricing.map((price) => ({
      id: price.id,
      label: price.label,
      hit: price.hit,
      miss: price.miss,
      out: price.out,
    })),
    pricingCustom: resolved.custom,
    ledger,
    warnings: [
      ...(resolved.invalid ? [{ code: 'pricing-invalid' }] : []),
      ...agg.warnings,
      // An empty dashboard should explain itself rather than look like ¥0 spend.
      ...(lastScan && lastScan.files === 0 && lastScan.failed === 0 ? [{ code: 'no-sessions' }] : []),
      ...(lastScan && lastScan.index === 'corrupt' ? [{ code: 'index-corrupt' }] : []),
      // A session file that cannot be read hides real spend; say so instead of
      // letting the numbers quietly come up short.
      ...(lastScan && lastScan.failed > 0 ? [{ code: 'session-unreadable', count: lastScan.failed }] : []),
    ],
  };

  // Project is user-controlled, so avoid retaining one snapshot for every
  // arbitrary key forever. Drop expired entries and bound live snapshots FIFO.
  for (const [key, entry] of snapshotCache) {
    if (now < entry.builtAt || now - entry.builtAt >= SNAPSHOT_TTL_MS) snapshotCache.delete(key);
  }
  snapshotCache.delete(cacheKey);
  while (snapshotCache.size >= MAX_SNAPSHOTS) snapshotCache.delete(snapshotCache.keys().next().value);
  snapshotCache.set(cacheKey, { builtAt: now, payload });
  return payload;
}

/* ------------------------------------------------------------------ */
/* CSV export                                                          */
/* ------------------------------------------------------------------ */

const CSV_FORMULA = /^[=+\-@\t\r]/;

/** RFC 4180 cell, with a guard against spreadsheet formula injection. */
export function csvEscape(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (typeof value === 'string' && CSV_FORMULA.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvTable(rows) {
  return `${rows.map((row) => row.map(csvEscape).join(',')).join('\n')}\n`;
}

export function buildCsv(payload, scope = 'days') {
  if (scope === 'sessions') {
    // Same reconciliation rule as the panel: the ranked rows plus a final
    // "other" row always add up to the window total.
    const rows = [['session', 'workspace', 'session_id', 'project', 'calls', 'tokens', 'cost', 'first_at', 'last_at']];
    const sessions = (payload && payload.sessions) || { rows: [], otherCost: 0 };
    const stamp = (value) => (value ? new Date(value).toISOString() : '');
    for (const session of sessions.rows || []) {
      rows.push([
        session.key,
        session.workspace,
        session.id,
        session.project ? session.project.path || session.project.name : '',
        session.calls,
        session.tokens,
        session.cost,
        stamp(session.firstAt),
        stamp(session.lastAt),
      ]);
    }
    if (sessions.otherCost) {
      rows.push([
        'other',
        '',
        '',
        '',
        sessions.otherCalls || 0,
        sessions.otherTokens || 0,
        round(sessions.otherCost),
        '',
        '',
      ]);
    }
    return csvTable(rows);
  }
  if (scope === 'projects') {
    const rows = [['project', 'path', 'calls', 'tokens', 'cost', 'peak_cost', 'share']];
    for (const project of (payload && payload.projects) || []) {
      rows.push([project.name, project.path, project.calls, project.tokens, project.cost, project.peakCost, project.share]);
    }
    return csvTable(rows);
  }
  const rows = [
    [
      'day',
      'calls',
      'tokens',
      'cost',
      'cost_cache',
      'cost_miss',
      'cost_out',
      'cache_saved',
      'peak_cost',
      'valley_cost',
      'saving_if_valley',
      'peak_share',
      'hit_rate',
      'holiday',
    ],
  ];
  for (const day of (payload && payload.days) || []) {
    rows.push([
      day.day,
      day.calls,
      day.tokens,
      day.cost,
      day.costCache,
      day.costMiss,
      day.costOut,
      day.cacheSaved,
      day.peakCost,
      day.valleyCost,
      day.savingIfValley,
      round(day.peakShare),
      round(day.hitRate),
      day.holiday || '',
    ]);
  }
  return csvTable(rows);
}

/* ------------------------------------------------------------------ */
/* HTTP surface                                                        */
/* ------------------------------------------------------------------ */

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': String(body.length),
  });
  res.end(body);
}

export const name = NS;

/**
 * Wait for the HTTP carrier before applying.
 *
 * Without this the bundle can be applied before `webServer` exists (cold start
 * ordering), the route never gets registered, and the client half sits on a 404
 * until someone reloads the plugin by hand.
 */
export const inject = ['webServer'];

export function apply(ctx) {
  const webServer = (typeof ctx.get === 'function' && ctx.get('webServer')) || ctx.webServer;
  if (!webServer || typeof webServer.register !== 'function') {
    ctx.logger?.warn?.(`[${NS}] no webServer in this profile; dashboard route skipped`);
    return;
  }

  const trustCheck = (req, res) => {
    try {
      const connection = (typeof ctx.get === 'function' && ctx.get('connection')) || ctx.connection;
      if (!connection || typeof connection.requestRejection !== 'function') return false;
      const rejection = connection.requestRejection(req);
      if (rejection === undefined || rejection === null || rejection === false) return false;
      res.statusCode = typeof rejection === 'number' ? rejection : 403;
      res.end();
      return true;
    } catch {
      return false;
    }
  };

  const register = (route) => {
    try {
      return webServer.register(route);
    } catch (error) {
      // Hot reload can apply the new half before the old one finalises; a
      // duplicate route must not take the whole plugin down.
      ctx.logger?.warn?.(`[${NS}] route ${route.path} not registered: ${String((error && error.message) || error)}`);
      return () => {};
    }
  };

  const dispose = register({
    kind: 'exact',
    path: `${ROUTE_BASE}/data`,
    handler: async (req, res) => {
      if (trustCheck(req, res)) return;
      if ((req.method || 'GET').toUpperCase() !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'method not allowed' });
        return;
      }
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const fresh = url.searchParams.get('fresh') === '1' || url.searchParams.get('fresh') === 'true';
      const days = normalizeDays(url.searchParams.get('days'));
      const project = url.searchParams.get('project');
      const pricing = url.searchParams.get('pricing');
      try {
        sendJson(res, 200, buildSnapshot({ days, fresh, project, pricing }));
      } catch (error) {
        sendJson(res, 500, { ok: false, error: String((error && error.stack) || error) });
      }
    },
  });

  const disposeExport = register({
    kind: 'exact',
    path: `${ROUTE_BASE}/export.csv`,
    handler: async (req, res) => {
      if (trustCheck(req, res)) return;
      if ((req.method || 'GET').toUpperCase() !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'method not allowed' });
        return;
      }
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const days = normalizeDays(url.searchParams.get('days'));
      const requestedScope = url.searchParams.get('scope');
      const scope = requestedScope === 'projects' || requestedScope === 'sessions' ? requestedScope : 'days';
      const project = url.searchParams.get('project');
      const pricing = url.searchParams.get('pricing');
      try {
        const snapshot = buildSnapshot({ days, fresh: true, project, pricing });
        const body = Buffer.from(`\uFEFF${buildCsv(snapshot, scope)}`, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="dsh-usage-${dayKey(Date.now())}-${days}d-${scope}.csv"`,
          'Cache-Control': 'no-store',
          'Content-Length': String(body.length),
        });
        res.end(body);
      } catch (error) {
        sendJson(res, 500, { ok: false, error: String((error && error.stack) || error) });
      }
    },
  });

  ctx.effect(() => () => {
    dispose();
    disposeExport();
  }, `${NS}: dashboard route`);
}

/* ------------------------------------------------------------------ */
/* Doctor: node index.js --doctor [--json]                             */
/* ------------------------------------------------------------------ */

function doctorReport(now) {
  const turns = collectTurns({ now });
  const scan = getScanStats() || {};
  const ledger = readLedger();
  const indexFile = indexFilePath();
  let indexBytes = null;
  try {
    indexBytes = fs.statSync(indexFile).size;
  } catch {
    indexBytes = null;
  }
  const models = new Map();
  const sessionKeys = new Set();
  let unattributed = 0;
  for (const turn of turns) {
    const key = turn.model || 'unknown';
    models.set(key, (models.get(key) || 0) + 1);
    if (turn.session && turn.session.key) sessionKeys.add(turn.session.key);
    else unattributed += 1;
  }
  return {
    version: VERSION,
    day: dayKey(now),
    turns: turns.length,
    sessions: {
      root: path.join(os.homedir(), '.dsh', 'sessions'),
      files: scan.files || 0,
      parsed: scan.parsed || 0,
      reused: scan.reused || 0,
      failed: scan.failed || 0,
      pruned: scan.pruned || 0,
      dropped: scan.dropped || 0,
      ms: scan.ms || 0,
    },
    // How many distinct logs the leaderboard can name, and how many turns the
    // scan could not attribute to any of them.
    sessionKeys: sessionKeys.size,
    unattributedTurns: unattributed,
    index: { file: indexFile, bytes: indexBytes, source: scan.index || 'miss', wrote: Boolean(scan.wrote) },
    models: [...models]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([model, calls]) => ({ model, calls })),
    ledger: {
      file: ledger.file,
      ok: ledger.ok,
      date: ledger.date ?? null,
      todayUsage: ledger.todayUsage ?? null,
      balance: ledger.balance ?? null,
      updatedAt: ledger.updatedAt ?? null,
    },
    calendar: { years: CALENDAR_YEARS, holidays: OFF_DAYS.size, workdays: WORKDAYS.size },
  };
}

function runDoctor(args) {
  const report = doctorReport(Date.now());
  if (args.includes('--json')) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  const ms = (value) => `${value} ms`;
  const lines = [
    `${NS} ${report.version} · ${report.day} · ${report.turns} turns`,
    `sessions  ${report.sessions.root}`,
    `          ${report.sessions.files} files · parsed ${report.sessions.parsed} · reused ${report.sessions.reused} · failed ${report.sessions.failed} · pruned ${report.sessions.pruned} · ${ms(report.sessions.ms)}`,
    `sessions  ${report.sessionKeys} keys · ${report.unattributedTurns} unattributed turns`,
    `index     ${report.index.file} (${report.index.bytes === null ? 'missing' : `${report.index.bytes} B`}) · ${report.index.source}${report.index.wrote ? ' → written' : ''}`,
    `ledger    ${report.ledger.ok ? `${report.ledger.date || 'no date'} · today ${report.ledger.todayUsage ?? '?'} · balance ${report.ledger.balance ?? '?'}` : 'missing'} ${report.ledger.file}`,
    `calendar  ${report.calendar.years} years · ${report.calendar.holidays} holidays · ${report.calendar.workdays} make-up workdays`,
    `models    ${report.models.map((entry) => `${entry.model} ${entry.calls}`).join(' · ') || 'none'}`,
  ];
  if (report.sessions.files === 0) lines.push('note      no session files under this home directory');
  if (report.unattributedTurns > 0)
    lines.push(`note      ${report.unattributedTurns} turn(s) carry no session identity; they show as one unknown row`);
  if (report.sessions.failed > 0) lines.push(`note      ${report.sessions.failed} file(s) could not be read and will be retried`);
  process.stdout.write(`${lines.join('\n')}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes('--doctor')) runDoctor(args);
  else process.stdout.write(`usage: node index.js --doctor [--json]\n`);
}
