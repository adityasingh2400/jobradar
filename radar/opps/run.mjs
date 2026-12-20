#!/usr/bin/env node
// Opportunity radar: hackathons, fellowships, residencies and programs, next to the job radar's internships.
//   node radar/opps/run.mjs auto        what the LaunchAgent runs: collect, X when due, the scout once a day, publish
//   node radar/opps/run.mjs collect     collectors only, then publish
//   node radar/opps/run.mjs x [--force] read the X searches now        x-login   sign in to X once, by hand
//   node radar/opps/run.mjs scout       run the Claude scout now
//   node radar/opps/run.mjs done "TreeHacks"   applied or not wanted: leave it out from now on (kept on this Mac)
//   node radar/opps/run.mjs show        print today's ranking          --dry     never publish
// Published to the `opps` branch: top.json (small, for the widget) and opps.json (everything).

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DataStore } from '../store.mjs';
import * as C from './collect.mjs';
import * as R from './rank.mjs';
import { readX, login } from './xweb.mjs';
import * as S from './scout.mjs';
import { DAY, cleanUrl, normName } from './lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const cfg = JSON.parse(readFileSync(join(ROOT, 'config/opps.json'), 'utf8'));
const HOME = process.env.HOME, DIR = join(HOME, '.jobradar', 'opps-state');
const [cmd = 'show'] = process.argv.slice(2), has = (f) => process.argv.includes(`--${f}`);
mkdirSync(DIR, { recursive: true });
const load = (n, d) => { try { return JSON.parse(readFileSync(join(DIR, n), 'utf8')); } catch { return d; } };
const save = (n, v) => writeFileSync(join(DIR, n), JSON.stringify(v));
const log = (...a) => console.log(new Date().toISOString().slice(0, 19).replace('T', ' '), ...a);
const run = (bin, args, ms = 120_000) => execFileSync(bin, args, { encoding: 'utf8', timeout: ms, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });

/** What he already applied to or dismissed. It stays on this Mac: it only decides what is left out. */
function handled() {
  try {
    const t = JSON.parse(run('gh', ['api', '-H', 'Accept: application/vnd.github.raw', 'repos/adityasingh2400/jobradar-tracker/contents/tracker.json']));
    const ids = new Set(Object.keys(t.dismissed || {})), titles = new Set();
    for (const i of Object.values(t.items || {})) if (i.status !== 'To Apply') { ids.add(i.jobId || i.id); ids.add(cleanUrl(i.link)); titles.add(`${i.company}|${i.title}`.toLowerCase()); }
    save('handled.json', { ids: [...ids], titles: [...titles] });
  } catch (e) { log('tracker not read, using the last copy:', e.message.slice(0, 80)); }
  const h = load('handled.json', { ids: [], titles: [] }), ids = new Set(h.ids), titles = new Set(h.titles);
  return (j) => ids.has(j.id) || ids.has(cleanUrl(j.u)) || titles.has(`${j.c}|${j.t}`.toLowerCase());
}

function radarJobs() {
  const p = join(HOME, '.jobradar', 'data', 'jobs.json'); // the job runner's own working copy
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : [];
}

async function collect() {
  const status = {}, cache = load('luma.json', {});
  const x = load('x-posts.json', []);
  let mail = [];
  try { mail = JSON.parse(run('/usr/bin/python3', [join(ROOT, 'radar/opps/mail_links.py'), '4'])); status.mail = mail.length; } catch (e) { status.mail = 'failed: ' + e.message.slice(0, 80); }
  const links = [...mail, ...x.flatMap((p) => p.links || [])];
  const step = async (name, fn) => { try { const r = await fn(); status[name] = r.length; return r; } catch (e) { status[name] = 'failed: ' + e.message.slice(0, 120); return load(`last-${name}.json`, []); } };
  const lists = await Promise.all([['luma', () => C.luma(cfg, { cache, links })], ['mlh', () => C.mlh(cfg)], ['devpost', () => C.devpost(cfg)], ['cerebralvalley', () => C.cerebralValley(cfg)]]
    .map(async ([n, f]) => { const r = await step(n, f); if (typeof status[n] === 'number') save(`last-${n}.json`, r); return r; }));
  for (const [k, v] of Object.entries(cache)) if (Date.now() - v.at > 40 * DAY) delete cache[k];
  save('luma.json', cache);
  const pages = load('pages.json', {}), w = await C.watchPages(cfg, pages);
  save('pages.json', pages);
  const pending = load('changed.json', []).filter((c) => !w.changed.some((n) => n.name === c.name));
  save('changed.json', [...w.changed, ...pending].slice(0, 40));
  status.watch = `${Object.keys(pages).length} pages, ${w.changed.length} changed` + (w.errors.length ? `, ${w.errors.length} unreachable` : '');
  if (w.errors.length) log('watch:', w.errors.join(' ; '));
  save('collected.json', { at: Date.now(), lists });
  log('collected', JSON.stringify(status));
  return status;
}

function rank() {
  const now = Date.now();
  const scout = load('found.json', []).filter((o) => R.alive(o, now) && (!o.rolling || now - o.found < 45 * DAY));
  const rolling = cfg.watch.filter((w) => w.rolling).map((w) => ({ title: w.n, kind: w.k, org: w.org, url: w.apply || w.u, city: w.city, mode: '', rolling: true, note: w.note || '', src: 'watch', prize: 0, hosts: [] }));
  const done = load('done.json', []);
  const opps = R.merge([scout, ...load('collected.json', { lists: [] }).lists, rolling], cfg, now).filter((o) => !done.some((d) => ` ${normName(o.title)} `.includes(` ${d} `)));
  const jobs = R.internships(radarJobs(), cfg, handled(), now);
  const first = load('first.json', {});
  const all = [...opps, ...jobs].map((o) => {
    o.score = R.score(o, cfg, now); first[o.url] ??= now; o.first = first[o.url]; return o;
  }).sort((a, b) => b.score - a.score);
  save('first.json', first);
  return all;
}

const money = (n) => (n >= 1e6 ? `$${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `$${Math.round(n / 1000)}K` : n ? `$${n}` : '');
function why(o) {
  if (o.kind === 'internship') { const d = Math.floor((Date.now() - o.posted) / DAY); return d < 1 ? 'Posted today' : d === 1 ? 'Posted yesterday' : `Posted ${d} days ago`; }
  const note = (o.note || '').replace(/\b(due|closes) in \d+ days?\.?\s*/i, '');
  const by = o.host && !`${o.title} ${o.org}`.toLowerCase().includes(o.host.toLowerCase()) ? `With ${o.host}` : '';
  if (!['hackathon', 'competition'].includes(o.kind)) return note || by || (o.prize ? money(o.prize) : '');
  return [o.prize ? `${money(o.prize)} in prizes` : '', by].filter(Boolean).join(', ') || note;
}
/** A title for two short lines: no season, degree or bracket noise, cut at a word. */
function short(o, max = 54) {
  let t = o.title.replace(/\s*[([][^)\]]*[)\]]/g, ' ');
  if (o.kind === 'internship') {
    t = t.replace(/\b(summer|fall|winter|spring)?\s*20\d\d\b(\s*(summer|start))?/gi, ' ').replace(/\b(BS|MS|BA|MEng|PhD|undergrad(uate)?|bachelor'?s?)\b([/,& ]+(BS|MS|BA|MEng)\b)*/gi, ' ');
    t = t.replace(/\bInternship\b/gi, 'Intern').replace(/\bSoftware (Development )?Engineer(ing)?\b/gi, 'Software').replace(/\s+/g, ' ').replace(/\s+,/g, ',').replace(/(\s*[,–—|-]\s*){2,}/g, ', ').replace(/^[\s,–—:/|-]+|[\s,–—:/|-]+$/g, '');
    if (!/\b(intern|resident)\b/i.test(t)) t += ' Intern';
    t = `${o.org}: ${t}`;
  } else t = t.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const parts = t.split(/\s[-–—|]\s|:\s(?=\S{3,}\s\S)/);
  if (o.kind !== 'internship' && parts[0].length >= 12 && parts[0].length <= max) return parts[0];
  return t.slice(0, max + 1).replace(/[\s,:–—-]+\S*$/, '').replace(/[\s,:&–—-]+$|\s+(and|of|for|the|with|in)$/i, '');
}
const cut = (t, max) => (t.length <= max ? t : t.slice(0, max + 1).replace(/[\s,:–—-]+\S*$/, '')).replace(/[\s,:&+–—-]+$|\s+(and|of|for|the|with|in|x|-)$/i, '');
/** For one line each: what it is (no year), and for an internship its field. */
function names(o, max = 24) {
  if (o.kind !== 'internship') return { head: cut(short(o, 80).replace(/^(\d+ )?-team\s/, '').replace(/,?\s*\b(spring|summer|fall|winter)?\s*20\d\d\b/gi, '').replace(/\s+/g, ' ').trim(), max), sub: cut((o.title.match(/\s[-–—]\s(.{4,})$/) || [])[1] || '', max) };
  const head = [`${o.org} internship`, `${o.org} intern`, o.org].find((s) => s.length <= max) || cut(o.org, max);
  const role = short(o, 120).slice(o.org.length + 2), parts = role.split(/\s[-–—|]\s|:\s|,\s/).map((s) => s.trim());
  const field = parts.map((p) => p.replace(/\b(intern|resident)\b/gi, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const best = field.find((p) => !/^(software|research|engineer(ing)?|AI\/ML|machine learning( engineer)?)$/i.test(p)) || field[0] || 'Software';
  return { head, sub: cut(best, max) };
}
const slim = (o) => ({ id: createHash('sha1').update(o.url).digest('hex').slice(0, 10), ...names(o), short: short(o, 44), posted: o.posted || 0, title: o.title.slice(0, 90), kind: o.kind, org: o.org || '', url: o.url, city: o.mode === 'online' ? 'Online' : (o.city || '').replace(/^San Francisco Bay Area$/, 'Bay Area').replace(/, (California|Calif|CA|USA?|United States)\b.*/, '').slice(0, 40), start: o.start || 0, deadline: o.deadline || 0, rolling: !!o.rolling, prize: ['hackathon', 'competition'].includes(o.kind) ? o.prize || 0 : 0, why: why(o).slice(0, 60), tier: o.t || o.tier || '', score: o.score, first: o.first });

function publish(all, status) {
  const top = R.pick(all.filter((o) => o.score >= 40), 12).map(slim);
  const now = Date.now();
  const soon = all.filter((o) => o.deadline && o.deadline - now < 14 * DAY && o.score >= 55).sort((a, b) => a.deadline - b.deadline).slice(0, 8).map(slim);
  const files = { 'top.json': JSON.stringify({ at: new Date(now).toISOString(), top, soon }), 'opps.json': JSON.stringify({ at: new Date(now).toISOString(), status, items: all.slice(0, 300).map((o) => ({ ...slim(o), srcs: o.srcs, evidence: o.evidence, seenAt: o.seenAt })) }) };
  save('top.json', { at: now, top, soon });
  if (has('dry')) { log('dry run, not published'); return; }
  const store = new DataStore({ dir: join(HOME, '.jobradar', 'opps-data'), remote: `https://github.com/${cfg.repo}.git`, branch: cfg.branch, log });
  store.ensure();
  for (let i = 0; i < 3; i++) { store.pull(); const r = store.publish(files, `opps ${new Date(now).toISOString().slice(0, 16)}`); if (!r.conflict) { log('published', r.sha?.slice(0, 7), `${top.length} top, ${all.length} in all`); return; } }
  log('publish lost the race three times');
}

async function doX(force) {
  const state = load('x-state.json', {});
  let r;
  try { r = await readX(cfg, state, { log, force }); } catch (e) { r = { posts: [], note: 'failed: ' + e.message }; }
  save('x-state.json', state);
  const old = load('x-posts.json', []).filter((p) => Date.now() - Date.parse(p.at || 0) < 4 * DAY);
  save('x-posts.json', [...r.posts, ...old].slice(0, 300));
  log('x:', r.note);
  return r.note;
}

async function doScout() {
  const posts = load('x-posts.json', []).filter((p) => !p.told).sort((a, b) => (b.links?.length ? 1 : 0) - (a.links?.length ? 1 : 0) || b.likes - a.likes);
  const changed = load('changed.json', []);
  const res = await S.runClaude(S.prompt(cfg, { known: rank().filter((o) => o.kind !== 'internship'), changed, posts }));
  const { keep, dropped } = await S.check(res.found);
  const old = load('found.json', []), key = (o) => o.url;
  save('found.json', [...keep, ...old.filter((o) => !keep.some((k) => key(k) === key(o)))].slice(0, 400));
  save('changed.json', changed.slice(14));
  const told = new Set(posts.slice(0, 45).map((p) => p.url));
  save('x-posts.json', load('x-posts.json', []).map((p) => (told.has(p.url) ? { ...p, told: 1 } : p)));
  save('scout.json', { at: Date.now(), kept: keep.length, dropped, cost: res.cost, turns: res.turns });
  log(`scout: ${keep.length} kept, ${dropped.length} dropped, ${res.turns} turns, ${Math.round(res.ms / 1000)} s`);
  for (const d of dropped) log('  dropped', d);
}

const status = { at: new Date().toISOString() };
if (cmd === 'x-login') process.exit((await login()) ? 0 : 1);
else if (cmd === 'done') {
  const n = normName(process.argv.slice(3).filter((a) => !a.startsWith('--')).join(' '));
  if (n.length < 4) { console.error('Say which one, in a word or two of its title.'); process.exit(1); }
  save('done.json', [...new Set([...load('done.json', []), n])]); console.log(`"${n}" is left out from now on.`); publish(rank(), status);
} else if (cmd === 'x') await doX(has('force'));
else if (cmd === 'scout') { await doScout(); publish(rank(), status); }
else if (cmd === 'collect') { Object.assign(status, await collect()); publish(rank(), status); }
else if (cmd === 'auto') {
  status.x = await doX(false);
  Object.assign(status, await collect());
  if (Date.now() - load('scout.json', { at: 0 }).at > 20 * 3_600_000) { try { await doScout(); } catch (e) { status.scout = e.message; log('scout failed:', e.message); } }
  status.scout ??= new Date(load('scout.json', { at: 0 }).at).toISOString();
  publish(rank(), status);
} else {
  for (const o of R.pick(rank(), 16)) console.log(String(o.score).padStart(4), o.kind.padEnd(11), (o.t || ' ').padEnd(2), o.title.slice(0, 62).padEnd(63), (o.org || '').slice(0, 22).padEnd(23), (o.mode === 'online' ? 'Online' : o.city || '').slice(0, 20).padEnd(21), o.deadline ? 'due ' + new Date(o.deadline - DAY / 2).toISOString().slice(0, 10) : o.start ? 'on ' + new Date(o.start).toISOString().slice(0, 10) : o.rolling ? 'rolling' : '', '|', why(o), '|', o.srcs.join('+'));
}
