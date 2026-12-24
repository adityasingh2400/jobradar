#!/usr/bin/env node
// Radar runner.
//   node radar/run.mjs once     --runner actions   one sweep of everything due, publish, exit (GitHub Actions)
//   node radar/run.mjs daemon   --runner mac       continuous per-source scheduling (always-on Mac)
//   node radar/run.mjs discover                    rebuild the watchlist + pay data
//   node radar/run.mjs squash                      collapse data-branch history
//   node radar/run.mjs rebaseline --since <ISO>    re-mark mislabeled "new" jobs as baseline
//   node radar/run.mjs backfill-live --since <ISO> stamp board-appearance times on recent jobs
// Flags: --data-dir <dir>  --dry (never push)  --self-update (daemon: follow origin/main)

import { hostname } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as http from './lib/http.mjs';
import { isInternTitle, isProgramTitle, tierOf, normCompany } from './lib/classify.mjs';
import { loadAdapters, makeCanonicalizer } from './sources/index.mjs';
import { Engine, RULES_VERSION } from './engine.mjs';
import { DataStore } from './store.mjs';
import { discover, buildPay, isDead } from './discover.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(readFileSync(join(ROOT, 'config/config.json'), 'utf8'));

const argv = process.argv.slice(2);
const mode = argv[0] || 'once';
const flag = (n) => argv.includes(`--${n}`);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const runner = opt('runner', process.env.GITHUB_ACTIONS ? 'actions' : 'local');
const DRY = flag('dry');

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** True when a Mac laptop is running on its battery (pmset reports "Now drawing from 'Battery Power'"). */
function onBattery() {
  if (process.platform !== 'darwin') return false;
  try {
    return /'Battery Power'/.test(execFileSync('pmset', ['-g', 'batt'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }));
  } catch { return false; }
}

function codeVersion() {
  try { return execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return 'dev'; }
}

function remoteUrl() {
  const tok = process.env.RADAR_PUSH_TOKEN || process.env.GITHUB_TOKEN;
  return tok ? `https://x-access-token:${tok}@github.com/${cfg.repo}.git` : `https://github.com/${cfg.repo}.git`;
}

const dataDir = opt('data-dir', runner === 'actions' ? join(ROOT, '.data') : join(process.env.HOME, '.jobradar', 'data'));
const store = new DataStore({ dir: dataDir, remote: opt('remote', remoteUrl()), branch: cfg.dataBranch, log });

const adapters = await loadAdapters({ log });
const canon = makeCanonicalizer(adapters);
const engine = new Engine({ adapters, canon, config: cfg, log });
// What the adapters keep: internships and co-ops, and the programs nobody calls internships.
const ctx = {
  http, isInternTitle: (t) => isInternTitle(t) || isProgramTitle(t), log: (...a) => log('[adapter]', ...a),
  known: (sid, id) => engine.known(sid, id), wants: (title, company) => Boolean(engine.wants(title, company)),
};

function loadFromStore() {
  engine.load(store.read('jobs.json') || [], store.read('health.json') || {}, store.read('instances.json') || {});
  http.loadRest(engine.rest[runner]); // what turned this runner away before it was restarted
}

// ---------- tasks ----------
const MIN = 60_000;
const HOUR = 3_600_000;
// Elite companies are polled much more often than the long tail.
const ELITE_INTERVAL = { gh: 60, lever: 60, ashby: 60 };
// No board below tier S is polled more often than every 3 minutes, and the systems that carry hundreds of boards
// each name a calmer `pace` of their own: they see all of it as one visitor.
// Aggregators are exempt (one feed covers thousands of companies, and most answers are a cheap 304).
const MIN_INTERVAL_S = 180;
const TIERS = JSON.parse(readFileSync(join(ROOT, 'config/tiers.json'), 'utf8'));

/** What shares a queue: a source, except that every Workday cluster has its own, so a resting one holds up nobody. */
const laneOf = (a, inst) => (a.id === 'wd' && inst.host ? http.limiterKey(inst.host) : a.id);
const slowLane = (t) => t.lane !== t.a.id; // asked one request at a time, with a gap: it waits more than it works
const resting = (lane) => http.restingUntil(lane) > Date.now();

function buildTasks(watch) {
  const tasks = [];
  for (const a of adapters) {
    if (a.runners && !a.runners.includes(runner) && runner !== 'local') continue;
    const insts = a.kind === 'platform' ? (watch?.instances || []).filter((i) => i.a === a.id) : (a.instances || []);
    for (const inst of insts) {
      const tier = inst.tier || (inst.company ? tierOf(inst.company) : '');
      const hot = a.kind !== 'platform' || inst.hot;
      // Every site is re-checked at least every 15 min (hot) / 30 min (cold).
      let interval = hot ? Math.min(a.interval || 600, 900) : Math.min(a.coldInterval || (a.interval || 600) * 2, 1800);
      const eliteIv = ELITE_INTERVAL[a.id] ?? 180;
      if (tier === 'S') interval = Math.min(interval, eliteIv);
      else if (tier === 'A') interval = Math.min(interval, eliteIv * 2);
      if (tier !== 'S' && a.group !== 'aggregator') interval = Math.max(interval, MIN_INTERVAL_S);
      if (a.pace) interval = a.pace[tier] ?? (hot ? a.pace.hot : a.pace.cold);
      const rank = a.group === 'aggregator' || tier === 'S' ? 0 : a.kind === 'company' || tier === 'A' ? 1 : hot ? 2 : 3;
      tasks.push({ a, inst, key: inst.key, interval, rank, tier, lane: laneOf(a, inst) });
    }
  }
  return tasks;
}

/** When a task is next due. Failing sources back off, but never for long unless the board is gone. */
function dueAt(t, floorSec = 0) {
  const h = engine.inst[t.key];
  if (!h || (!h.ok && !h.errAt)) return 0;
  const base = Math.max(t.interval, floorSec) * 1000;
  let iv = base;
  if (/HTTP refused|pacing this host/.test(h.err || '')) iv = Math.min(base, 20 * MIN); // it was the server's speed limit, not this board: next in line again
  else if (h.fails) {
    const dead = h.fails >= 5 && [401, 403, 404, 410, 422].includes(h.code);
    iv = dead ? 12 * HOUR : Math.max(base, Math.min(base * Math.min(2 ** h.fails, 8), (t.rank <= 1 ? 15 : 45) * MIN));
  }
  return Math.max(h.ok || 0, h.errAt || 0) + iv;
}

/**
 * Most overdue first, relative to each task's own interval, with a bonus for important ranks.
 * (Pure rank ordering starves the long tail: elite/hot boards are always due again.)
 */
function score(t, now, floorSec) {
  const d = dueAt(t, floorSec);
  if (d === 0) return Infinity; // never polled
  return (now - d) / (Math.max(t.interval, floorSec) * 1000) + (3 - t.rank) * 0.75;
}
function byPriority(now, floorSec = 0) {
  return (x, y) => score(y, now, floorSec) - score(x, now, floorSec);
}

/** How long one look may take: 150 s, and on a server that is asked slowly the time its requests have to wait for their turn. */
const patience = (t) => 150_000 + (slowLane(t) ? 15 * http.leastGap(t.lane) : 0);

async function runTask(t) {
  const inst = t.inst; // same object every poll, so adapters may cache resolved state on it
  // Under new rules a board must be read in full once: a 304 would hide what the new rules now accept.
  const h = engine.inst[t.key];
  inst.etag = h?.rv === RULES_VERSION ? h.etag : undefined;
  inst.mark = h?.mk;
  const t0 = Date.now();
  let timer;
  try {
    const res = await Promise.race([
      t.a.poll(inst, ctx),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('poll timeout')), patience(t)); }),
    ]);
    if (!res || (!res.notModified && !Array.isArray(res.items))) throw new Error('adapter returned no items array');
    return { ...res, ms: Date.now() - t0 };
  } catch (error) {
    return { error, ms: Date.now() - t0 };
  } finally {
    clearTimeout(timer);
  }
}

// Per-source task caps. Without them, slow sources (Workday) fill every slot while waiting on
// their own rate limits and starve everything else (head-of-line blocking).
const TASK_CAPS = { gh: 12, lever: 6, ashby: 12, wd: 14, sr: 4, wk: 1, linkedin: 1, 'linkedin-co': 1 };
const capFor = (t) => (slowLane(t) ? 1 : t.a.concurrency ?? TASK_CAPS[t.a.id] ?? 4);

/** Run tasks round-robin across sources, honoring per-source caps and a global cap. */
function runPool(tasks, { global, deadline = Infinity, onResult }) {
  const queues = new Map();
  for (const t of tasks) {
    if (!queues.has(t.lane)) queues.set(t.lane, []);
    queues.get(t.lane).push(t);
  }
  const active = new Map();
  let inflight = 0;
  return new Promise((resolve) => {
    const pump = () => {
      if (Date.now() <= deadline) {
        let launched = true;
        while (inflight < global && launched) {
          launched = false;
          for (const [id, q] of queues) {
            if (inflight >= global) break;
            if (!q.length || resting(id) || (active.get(id) || 0) >= capFor(q[0])) continue;
            const t = q.shift();
            active.set(id, (active.get(id) || 0) + 1);
            inflight++;
            launched = true;
            runTask(t).then((res) => {
              onResult(t, res);
              active.set(id, active.get(id) - 1);
              inflight--;
              pump();
            });
          }
        }
      }
      const pending = Date.now() <= deadline && [...queues].some(([id, q]) => q.length && !resting(id));
      if (!inflight && !pending) resolve();
    };
    pump();
  });
}

function sourceSummary(tasks) {
  const by = new Map();
  const now = Date.now();
  for (const t of tasks) {
    const s = by.get(t.a.id) || { id: t.a.id, label: t.a.label, group: t.a.group, kind: t.a.kind, instances: 0, healthy: 0, failing: 0, never: 0, items: 0, lastOk: 0 };
    const h = engine.inst[t.key];
    s.instances++;
    if (!h?.ok) s.never++;
    else if (!h.fails && now - h.ok < Math.max(t.interval * 4000, 3 * 3_600_000)) s.healthy++;
    if (h?.fails) s.failing++;
    s.items += h?.n || 0;
    s.lastOk = Math.max(s.lastOk, h?.ok || 0);
    by.set(t.a.id, s);
  }
  return [...by.values()].sort((a, b) => a.id.localeCompare(b.id));
}

// ---------- publishing with compare-and-swap + replay ----------
let journal = []; // [task, result, at] since last successful publish

/** Per elite company: which direct feeds cover it, are they healthy, and what's open. */
function eliteSummary(tasks, outages = platformOutages(tasks)) {
  const now = Date.now();
  const openBy = new Map();
  for (const j of engine.jobs.values()) {
    if (engine.status(j, now).st !== 'open') continue;
    const k = normCompany(j.c);
    const e = openBy.get(k) || { n: 0, srcs: new Set() };
    e.n++;
    for (const sid of Object.keys(j.src || {})) e.srcs.add(sid);
    openBy.set(k, e);
  }
  const instBy = new Map();
  for (const t of tasks) {
    if (isDead(engine.inst[t.key], now)) continue;
    for (const name of t.inst.names || [t.inst.company || '']) {
      const k = normCompany(name);
      if (!k) continue;
      if (!instBy.has(k)) instBy.set(k, []);
      instBy.get(k).push(t);
    }
  }
  const seen = new Set();
  const out = [];
  for (const name of TIERS.S || []) {
    const k = normCompany(name);
    if (seen.has(k)) continue;
    seen.add(k);
    // A company that moved its hiring to a parent (Cursor and xAI to SpaceX) is covered by the parent's board.
    const parent = MOVED.get(k);
    const ts = [...(instBy.get(k) || []), ...((parent && instBy.get(parent)) || [])];
    const open = openBy.get(k);
    if (!ts.length && !open) continue;
    // A board that answers "gone" (404/410/422) and has never worked is a stale link, not an outage;
    // so is the old board of a company that moved.
    const gone = (h) => h.fails && [404, 410, 422].includes(h.code) && (parent || !h.ok || now - h.ok > 3 * 24 * HOUR);
    const feeds = ts.filter((t) => !gone(engine.inst[t.key] || {})).map((t) => {
      const h = engine.inst[t.key] || {};
      const fresh = h.ok && now - h.ok < Math.max(4 * t.interval * 1000, 20 * MIN);
      const f = { key: t.key, src: t.a.id, label: t.a.label, ok: h.ok || 0, fails: h.fails || 0, n: h.n ?? null, err: h.err || '', healthy: Boolean(fresh && !h.fails) };
      if (!f.healthy && outages.has(t.a.id)) f.outage = true;
      return f;
    });
    // A feed whose whole platform is down is the vendor's outage, reported once in the alerts, not this company's.
    const directFeeds = feeds.filter((f) => !f.src.startsWith('linkedin') && !f.outage);
    const live = directFeeds.filter((f) => f.healthy).length;
    const state = !directFeeds.length ? (feeds.some((f) => f.outage) ? 'outage' : 'aggregators')
      : live === directFeeds.length ? 'ok' : live ? 'degraded' : 'down';
    out.push({ name, state, open: open?.n || 0, sources: [...(open?.srcs || [])].sort(), feeds });
  }
  return out;
}

// Companies whose hiring moved to a parent's board: config/tiers.json "_moved": { "Child": "Parent" }.
const MOVED = new Map(Object.entries(TIERS._moved || {}).map(([c, p]) => [normCompany(c), normCompany(p)]));

/**
 * Platforms on which every board is failing at once: that is the vendor down (iCIMS and Jibe from
 * 2026-12-17, DNS for their career sites gone), not each company's feed. id -> { label, n, failing, lastOk }.
 */
function platformOutages(tasks) {
  const now = Date.now();
  const by = new Map();
  for (const t of tasks) {
    if (t.a.kind !== 'platform') continue;
    const h = engine.inst[t.key];
    if (isDead(h, now)) continue;
    const s = by.get(t.a.id) || { label: t.a.label, n: 0, failing: 0, recent: 0, lastOk: 0 };
    s.n++;
    if (h?.fails) s.failing++;
    else if (h?.ok && now - h.ok < HOUR) s.recent++;
    s.lastOk = Math.max(s.lastOk, h?.ok || 0);
    by.set(t.a.id, s);
  }
  const out = new Map();
  for (const [id, s] of by) if (s.n >= 20 && !s.recent && s.failing >= 0.9 * s.n && now - s.lastOk > HOUR) out.set(id, s);
  return out;
}

const ptTime = (ms) => new Date(ms).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function alertsFrom(tasks, elite, outages = platformOutages(tasks)) {
  const now = Date.now();
  const alerts = [];
  for (const [id, s] of outages) {
    const hit = elite.filter((e) => e.feeds.some((f) => f.outage && f.src === id)).map((e) => e.name);
    alerts.push({ level: 'warn', text: `${s.label} is down for every company${s.lastOk ? ` since ${ptTime(s.lastOk)} PT` : ''} (${s.failing} of ${s.n} boards failing): a vendor outage, nothing to fix on our side${hit.length ? `. ${hit.join(', ')} covered by aggregators meanwhile` : ''}` });
  }
  const wd = tasks.filter((t) => t.a.id === 'wd'), unread = wd.filter((t) => now - (engine.inst[t.key]?.ok || 0) > 24 * HOUR);
  if (unread.length >= 50) alerts.push({ level: 'warn', text: `Workday answers slowly: ${unread.length} of its ${wd.length} career sites have not been read for a day. The public lists carry about half of what those companies post` });
  for (const e of elite) {
    if (e.state !== 'down') continue;
    const worst = e.feeds.find((f) => !f.healthy && !f.src.startsWith('linkedin'));
    const since = Math.max(0, ...e.feeds.filter((f) => !f.src.startsWith('linkedin')).map((f) => f.ok || 0));
    if (since && now - since < 30 * MIN) continue;
    alerts.push({ level: 'warn', text: `${e.name}: direct feed ${worst?.label || ''} failing${worst?.err ? ` (${worst.err.slice(0, 80)})` : ''}; covered by aggregators meanwhile` });
  }
  for (const t of tasks) {
    const h = engine.inst[t.key];
    if (t.a.group === 'aggregator' && !t.a.id.startsWith('linkedin') && h?.fails && now - (h.ok || 0) > 30 * MIN) {
      alerts.push({ level: 'warn', text: `${t.a.label} feed failing: ${String(h.err || '').slice(0, 80)}` });
    }
    if (h?.suspect && t.rank <= 1) alerts.push({ level: 'info', text: `${t.inst.company || t.a.label}: returned far fewer postings than usual; holding closures until confirmed` });
  }
  return alerts.slice(0, 12);
}

async function publish(tasks, runnerInfo, message) {
  for (let attempt = 0; attempt < 5; attempt++) {
    engine.pruneInstances(new Set(tasks.map((t) => t.key)));
    engine.rest = { ...engine.rest, [runner]: http.restState() };
    const outages = platformOutages(tasks);
    const elite = eliteSummary(tasks, outages);
    const files = engine.serialize({ runner, runnerInfo, sources: sourceSummary(tasks), elite, alerts: alertsFrom(tasks, elite, outages) });
    if (DRY) { log(`dry run: would publish (${(files['jobs.json'].length / 1e6).toFixed(2)} MB jobs)`); return { ok: true }; }
    const r = store.publish(files, message);
    if (r.ok) { journal = []; engine.changed = false; return r; }
    log(`publish conflict (attempt ${attempt + 1}); replaying ${journal.length} polls on latest data`);
    store.pull();
    loadFromStore();
    for (const [t, res, at] of journal) engine.applyPoll(t.a, t.inst, res, at);
    await sleep(500 + Math.random() * 1500);
  }
  throw new Error('publish failed after 5 attempts');
}

async function ensureWatchlist() {
  let watch = store.read('watchlist.json');
  if (!watch) {
    log('no watchlist yet: running discovery');
    watch = await discover({ adapters, http, prev: null, log });
    const pay = await buildPay(http, log);
    if (!DRY) {
      const files = { 'watchlist.json': JSON.stringify(watch) };
      if (pay) files['pay.json'] = JSON.stringify(pay);
      for (let i = 0; i < 5; i++) {
        const r = store.publish(files, 'discover: initial watchlist');
        if (r.ok) break;
        store.pull();
      }
    }
  }
  return watch;
}

function applyResult(t, res, at, stats) {
  const out = engine.applyPoll(t.a, t.inst, res, at);
  journal.push([t, res, at]);
  stats.polls++;
  if (res.error) {
    stats.errors++;
    if ((engine.inst[t.key]?.fails || 0) <= 2) log(`  ✗ ${t.key}: ${String(res.error.message || res.error).slice(0, 140)}`);
  }
  if (out.added.length) {
    stats.added += out.added.length;
    for (const id of out.added.slice(0, 5)) {
      const j = engine.jobs.get(id);
      log(`  ★ NEW ${j?.c} — ${j?.t} [${t.a.id}]`);
    }
  }
  stats.closed += out.closed;
}

// ---------- modes ----------
async function once() {
  const started = Date.now();
  store.ensure();
  store.pull();
  loadFromStore();
  const macAt = engine.runners?.mac?.at || 0;
  // A Mac that paused itself (on battery) is not covering anything, however fresh its last publish.
  if (runner === 'actions' && !flag('force') && !engine.runners?.mac?.paused && Date.now() - macAt < cfg.macFreshMinutes * 60_000) {
    log(`Mac runner is live (last publish ${Math.round((Date.now() - macAt) / 1000)}s ago); skipping this sweep.`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'skipped=true\n');
    return;
  }
  const watch = await ensureWatchlist();
  const tasks = buildTasks(watch);
  const floor = runner === 'actions' ? cfg.actions.minIntervalSeconds : 0;
  const now = Date.now();
  const due = tasks.filter((t) => dueAt(t, floor) <= now).sort(byPriority(now, floor));
  log(`${runner}: ${due.length}/${tasks.length} instances due`);
  const budget = (cfg.actions.budgetSeconds || 210) * 1000;
  const stats = { polls: 0, errors: 0, added: 0, closed: 0 };
  await runPool(due, {
    global: cfg.actions.concurrency || 48,
    deadline: started + budget,
    onResult: (t, res) => applyResult(t, res, Date.now(), stats),
  });
  const info = { host: hostname(), version: codeVersion(), ...stats, requests: http.stats.requests, notModified: http.stats.notModified, ms: Date.now() - started };
  log(`sweep done: ${JSON.stringify(info)}`);
  const r = await publish(tasks, info, `${runner}: +${stats.added} new, ${stats.closed} closed, ${stats.polls} polls`);
  log(`published ${r.sha || ''} · ${engine.jobs.size} jobs tracked`);
}

async function daemon() {
  store.ensure();
  store.pull();
  loadFromStore();
  let watch = await ensureWatchlist();
  let tasks = buildTasks(watch);
  const conc = cfg.mac.concurrency || 24;
  http.setPatient(true);
  const inflight = new Set();
  let waiting = 0; // of those in flight, the ones on a slow lane: they do not take a slot from the others
  const activeBy = new Map();
  const stats = { polls: 0, errors: 0, added: 0, closed: 0, since: Date.now() };
  let lastPublish = 0;
  let lastTick = Date.now();
  let lastUpdateCheck = Date.now();
  let lastWatchCheck = Date.now();
  let publishing = false;
  // On battery the laptop stops polling (thousands of HTTPS requests a minute) and GitHub Actions
  // sweeps everything instead; polling resumes by itself on the charger. config mac.pauseOnBattery: false to opt out.
  const pauseOnBattery = cfg.mac.pauseOnBattery !== false;
  let paused = false;
  let lastPowerCheck = 0;
  log(`daemon (${runner}) watching ${tasks.length} instances across ${new Set(tasks.map((t) => t.a.id)).size} sources`);

  // Launch work the moment a slot frees up (not on a timer), round-robin across sources,
  // each within its own cap, most-overdue first. Nothing starves.
  let pumpQueued = false;
  function pump() {
    if (pumpQueued) return;
    pumpQueued = true;
    setImmediate(() => {
      pumpQueued = false;
      if (paused) return;
      const now = Date.now();
      const due = tasks.filter((t) => !inflight.has(t.key) && dueAt(t) <= now && !(slowLane(t) && http.turnAt(t.lane) > now));
      if (!due.length) return;
      due.sort(byPriority(now));
      const byAdapter = new Map();
      for (const t of due) {
        if (!byAdapter.has(t.lane)) byAdapter.set(t.lane, []);
        byAdapter.get(t.lane).push(t);
      }
      let launched = true;
      while (launched) {
        launched = false;
        for (const [id, q] of byAdapter) {
          if (!q.length || (activeBy.get(id) || 0) >= capFor(q[0]) || (!slowLane(q[0]) && inflight.size - waiting >= conc)) continue;
          const t = q.shift();
          inflight.add(t.key);
          if (slowLane(t)) waiting++;
          activeBy.set(id, (activeBy.get(id) || 0) + 1);
          launched = true;
          runTask(t).then((res) => {
            inflight.delete(t.key);
            if (slowLane(t)) waiting--;
            activeBy.set(id, activeBy.get(id) - 1);
            applyResult(t, res, Date.now(), stats);
            pump();
          });
        }
      }
    });
  }

  const doPublish = async () => {
    publishing = true;
    try {
      // Someone else (Actions, discovery) moved the branch: rebase onto it before writing.
      const head = store.remoteHead();
      if (head && head !== store.base) {
        store.pull();
        loadFromStore();
        for (const [t, res, at] of journal) engine.applyPoll(t.a, t.inst, res, at);
        const w = store.read('watchlist.json');
        if (w && w.generatedAt !== watch?.generatedAt) { watch = w; tasks = buildTasks(watch); log(`watchlist reloaded: ${tasks.length} instances`); }
      }
      const info = { host: hostname(), version: codeVersion(), ...stats, requests: http.stats.requests, notModified: http.stats.notModified, inflight: inflight.size, paused };
      const r = await publish(tasks, info, `mac: +${stats.added} new total, ${stats.polls} polls`);
      lastPublish = Date.now();
      if (!r.noop) log(`published ${String(r.sha || '').slice(0, 7)} · ${engine.jobs.size} jobs · ${stats.polls} polls · ${stats.added} new since start`);
    } catch (e) {
      log(`publish error: ${e.message}`);
      lastPublish = Date.now() - (cfg.mac.publishEverySeconds || 45) * 500; // retry sooner
    } finally {
      publishing = false;
    }
  };

  for (;;) {
    const now = Date.now();
    if (now - lastTick > 120_000) log(`woke up after ${Math.round((now - lastTick) / 1000)}s pause (sleep?)`);
    lastTick = now;

    if (pauseOnBattery && now - lastPowerCheck > 30_000) {
      lastPowerCheck = now;
      const battery = onBattery();
      if (battery !== paused) {
        paused = battery;
        log(paused ? 'on battery: polling paused, GitHub Actions covers until the charger is back' : 'on AC power: polling resumed');
        // Pausing: publish paused=true so Actions takes over at once. Resuming: pull what Actions
        // polled in the meantime first, so those boards aren't all due again.
        if (!publishing) await doPublish();
      }
    }

    const sincePub = Date.now() - lastPublish;
    if (paused) {
      // Save results of polls that were in flight at the pause; no heartbeats while paused.
      if (!publishing && journal.length && !inflight.size && sincePub > (cfg.mac.publishEverySeconds || 45) * 1000) await doPublish();
      await sleep(5000);
      continue;
    }

    pump();

    if (!publishing && ((engine.changed && sincePub > (cfg.mac.publishEverySeconds || 45) * 1000) || sincePub > (cfg.mac.heartbeatEverySeconds || 180) * 1000)) {
      await doPublish();
    }

    if (now - lastWatchCheck > (cfg.mac.watchlistReloadMinutes || 180) * 60_000) {
      lastWatchCheck = now;
      lastPublish = 0; // next publish checks remote head and reloads the watchlist
    }

    if (flag('self-update') && now - lastUpdateCheck > 20 * 60_000) {
      lastUpdateCheck = now;
      try {
        execFileSync('git', ['-C', ROOT, 'fetch', '-q', 'origin', 'main'], { stdio: 'ignore', timeout: 60_000 });
        const local = execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
        const remote = execFileSync('git', ['-C', ROOT, 'rev-parse', 'origin/main'], { encoding: 'utf8' }).trim();
        if (local !== remote) {
          // Only switch to new code that passes its own tests; a bad push must not take the runner down.
          const tmp = join(process.env.HOME, '.jobradar', 'update-check');
          execFileSync('rm', ['-rf', tmp]);
          execFileSync('mkdir', ['-p', tmp]);
          execFileSync('sh', ['-c', `git -C "${ROOT}" archive origin/main | tar -x -C "${tmp}"`], { timeout: 60_000 });
          try {
            for (const t of ['test/engine.test.mjs', 'test/classify.test.mjs']) execFileSync(process.execPath, [join(tmp, t)], { cwd: tmp, stdio: 'ignore', timeout: 60_000 });
            execFileSync(process.execPath, ['-e', `import('${join(tmp, 'radar/sources/index.mjs')}').then(m=>m.loadAdapters({log(){}})).then(a=>{if(a.length<20)process.exit(1)})`], { stdio: 'ignore', timeout: 60_000 });
          } catch {
            log(`new code ${remote.slice(0, 7)} failed its tests; staying on ${local.slice(0, 7)}`);
            lastUpdateCheck = now + 40 * 60_000; // don't re-test the same bad commit constantly
            throw new Error('update rejected');
          }
          log('new code on origin/main passed tests: publishing, updating and restarting');
          if (journal.length) await doPublish();
          execFileSync('git', ['-C', ROOT, 'reset', '-q', '--hard', 'origin/main']);
          process.exit(0); // launchd restarts us on the new code
        }
      } catch (e) { log(`self-update check failed: ${e.message}`); }
    }

    await sleep(1000);
  }
}

async function runDiscover() {
  store.ensure();
  store.pull();
  const prev = store.read('watchlist.json');
  const watch = await discover({ adapters, http, prev, health: store.read('instances.json') || {}, log });
  const pay = await buildPay(http, log);
  if (DRY) { log('dry run: not publishing watchlist'); return; }
  for (let i = 0; i < 5; i++) {
    const files = { 'watchlist.json': JSON.stringify(watch) };
    if (pay) files['pay.json'] = JSON.stringify(pay);
    const r = store.publish(files, `discover: ${watch.instances.length} instances`);
    if (r.ok) { log(`watchlist published (${watch.instances.length} instances)`); return; }
    store.pull();
    await sleep(1000 + Math.random() * 2000);
  }
  throw new Error('could not publish watchlist');
}

/** Maintenance: jobs first seen since --since that weren't recently posted are re-marked as baseline. */
async function runRebaseline() {
  const since = Date.parse(opt('since', ''));
  if (!Number.isFinite(since)) throw new Error('--since <ISO time> required');
  store.ensure();
  for (let attempt = 0; attempt < 5; attempt++) {
    store.pull();
    loadFromStore();
    let n = 0;
    for (const j of engine.jobs.values()) {
      if (j.b || j.fs < since) continue;
      if (j.pa && j.fs - j.pa < 12 * HOUR) continue; // genuinely fresh posting
      j.b = 1;
      delete j.lv;
      n++;
    }
    const prevHealth = store.read('health.json') || {};
    const files = engine.serialize({ sources: prevHealth.sources, elite: prevHealth.elite, alerts: prevHealth.alerts });
    const r = store.publish(files, `maintenance: re-baseline ${n} jobs first seen since ${new Date(since).toISOString()}`);
    if (r.ok) { log(`re-baselined ${n} jobs`); return; }
    await sleep(1000);
  }
  throw new Error('rebaseline: could not publish');
}

/**
 * Maintenance: stamp `lv` (went up on the employer's board) on jobs first seen since --since whose
 * first source was the employer's complete listing. Recovers reposts that were dated by a stale
 * "first published" before the engine tracked board appearances.
 */
async function runBackfillLive() {
  const since = Date.parse(opt('since', ''));
  if (!Number.isFinite(since)) throw new Error('--since <ISO time> required');
  const direct = new Set(adapters.filter((a) => a.direct).map((a) => a.id));
  store.ensure();
  for (let attempt = 0; attempt < 5; attempt++) {
    store.pull();
    loadFromStore();
    let n = 0;
    for (const j of engine.jobs.values()) {
      if (j.b || j.lv || j.fs < since) continue;
      const first = Object.entries(j.src || {}).sort((a, b) => a[1].fs - b[1].fs)[0];
      if (!first || !direct.has(first[0]) || first[1].c !== 1 || first[1].fs - j.fs > 5 * MIN) continue;
      j.lv = first[1].fs;
      n++;
    }
    engine.changed = true;
    const prevHealth = store.read('health.json') || {};
    const files = engine.serialize({ sources: prevHealth.sources, elite: prevHealth.elite, alerts: prevHealth.alerts });
    const r = store.publish(files, `maintenance: board-appearance time on ${n} jobs first seen since ${new Date(since).toISOString()}`);
    if (r.ok) { log(`backfilled ${n} jobs`); return; }
    await sleep(1000);
  }
  throw new Error('backfill-live: could not publish');
}

async function runSquash() {
  store.ensure();
  for (let i = 0; i < 5; i++) {
    const r = store.squash(`squash @ ${new Date().toISOString()}`);
    if (r.ok) { log(`squashed data branch to ${r.sha}`); return; }
    await sleep(2000);
  }
  log('squash skipped (branch busy)');
}

process.on('unhandledRejection', (e) => { log('unhandled rejection:', e?.stack || e); });

try {
  if (mode === 'once') await once();
  else if (mode === 'daemon') await daemon();
  else if (mode === 'discover') await runDiscover();
  else if (mode === 'squash') await runSquash();
  else if (mode === 'rebaseline') await runRebaseline();
  else if (mode === 'backfill-live') await runBackfillLive();
  else { console.error(`unknown mode ${mode}`); process.exit(2); }
} catch (e) {
  log('fatal:', e?.stack || e);
  process.exit(1);
}
