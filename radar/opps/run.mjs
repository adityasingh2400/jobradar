#!/usr/bin/env node
// Opportunity radar: hackathons, fellowships, residencies and programs, next to the job radar's internships.
//   node radar/opps/run.mjs auto        what the LaunchAgent runs every 10 minutes: whatever is due, then publish if it changed
//   node radar/opps/run.mjs collect     collectors only, then publish
//   node radar/opps/run.mjs x [--force] read the X searches now        x-login   sign in to X once, by hand
//   node radar/opps/run.mjs scout       run the Claude scout now            quick     check the waiting leads now
//   node radar/opps/run.mjs done "TreeHacks"   applied or not wanted: leave it out from now on (kept on this Mac)
//   node radar/opps/run.mjs show        print today's ranking          --dry     never publish
// Published to the `opps` branch: top.json (small, for the widget) and opps.json (everything).

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DataStore } from '../store.mjs';
import * as C from './collect.mjs';
import * as R from './rank.mjs';
import { readX, login } from './xweb.mjs';
import * as S from './scout.mjs';
import { DAY, announces, cleanUrl, normName } from './lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const cfg = JSON.parse(readFileSync(join(ROOT, 'config/opps.json'), 'utf8'));
const HOME = process.env.HOME, DIR = join(HOME, '.jobradar', 'opps-state');
const [cmd = 'show'] = process.argv.slice(2), has = (f) => process.argv.includes(`--${f}`);
mkdirSync(DIR, { recursive: true });
const load = (n, d) => { try { return JSON.parse(readFileSync(join(DIR, n), 'utf8')); } catch { return d; } };
const save = (n, v) => writeFileSync(join(DIR, n), JSON.stringify(v));
const log = (...a) => console.log(new Date().toISOString().slice(0, 19).replace('T', ' '), ...a);
const run = (bin, args, ms = 120_000) => execFileSync(bin, args, { encoding: 'utf8', timeout: ms, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });

const HOUR = 3_600_000;
/** Each kind of work has its own pace. `due` is true when its time has come, and then notes it as done now. */
const times = load('times.json', {});
const due = (name, hours) => { if (Date.now() - (times[name] || 0) < hours * HOUR - 2 * 60_000) return false; times[name] = Date.now(); save('times.json', times); return true; };

/** What he already applied to or dismissed. It stays on this Mac: it only decides what is left out. */
function handled() {
  if (due('tracker', 0.5)) try {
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

/** all = every source in full. Otherwise only what is due: the big names and the flagship pages often, the long lists every 3 hours. */
async function collect(all = true) {
  const status = {}, cache = load('luma.json', {}), jobs = [];
  if (all || due('mail', 1)) try { const m = JSON.parse(run('/usr/bin/python3', [join(ROOT, 'radar/opps/mail_links.py'), '4'])); status.mail = m.length; save('mail-links.json', m); } catch (e) { status.mail = 'failed: ' + e.message.slice(0, 80); }
  // Programs the CS department forwards to its undergraduates: each one is looked at once, by the next quick check.
  if (all || due('campus', 3)) try {
    const list = JSON.parse(run('/usr/bin/python3', [join(ROOT, 'radar/opps/mail_links.py'), '21', '--campus'])), seen = new Set(load('campus.json', []));
    const fresh = list.filter((m) => !seen.has(m.id));
    addLeads(fresh.map((m) => ({ name: m.name, url: cleanUrl(m.url) || '', text: `Forwarded by the university's computer science department on ${new Date(m.at).toISOString().slice(0, 10)}`, why: 'campus list' })));
    save('campus.json', [...fresh.map((m) => m.id), ...seen].slice(0, 300));
    status.campus = `${list.length}, ${fresh.length} new`;
  } catch (e) { status.campus = 'failed: ' + e.message.slice(0, 80); }
  const links = [...load('mail-links.json', []), ...load('x-posts.json', []).flatMap((p) => p.links || [])];
  // A full read replaces the saved list; a quick one is laid over it.
  const step = (name, quick, fn) => jobs.push((async () => {
    try {
      const r = await fn(); status[name + (quick ? ' (quick)' : '')] = r.length;
      const urls = new Set(r.map((o) => o.url));
      save(`last-${name}.json`, quick ? [...r, ...load(`last-${name}.json`, []).filter((o) => !urls.has(o.url))] : r);
    } catch (e) { status[name] = 'failed: ' + e.message.slice(0, 120); }
  })());
  const full = due('full', 3) || all;
  if (full || due('luma', 0.5)) step('luma', !full, () => C.luma(cfg, { cache, links, quick: !full }));
  if (full || due('cerebralvalley', 0.5)) step('cerebralvalley', false, () => C.cerebralValley(cfg));
  if (full || due('devpost', 1)) step('devpost', !full, () => C.devpost(cfg, full ? {} : { pages: 1 }));
  if (full) step('mlh', false, () => C.mlh(cfg));
  await Promise.all(jobs);
  for (const [k, v] of Object.entries(cache)) if (Date.now() - v.at > 40 * DAY) delete cache[k];
  if (jobs.length) save('luma.json', cache);

  const pages = load('pages.json', {}), w = await C.watchPages(cfg, pages);
  save('pages.json', pages);
  if (w.opened.length) {
    const now = Date.now();
    save('drops.json', [...w.opened.map((p) => { const x = cfg.watch.find((v) => v.n === p.name); return { title: x.n, kind: x.k, org: x.org, url: p.url, city: x.city, mode: '', opened: now, deadline: p.deadline, note: 'Applications just opened', src: 'watch', prize: 0, hosts: [], tier: x.t }; }), ...load('drops.json', []).filter((d) => now - d.opened < 21 * DAY)]);
    addLeads(w.opened.map((p) => ({ ...p, why: 'just opened' })));
    log('JUST OPENED:', w.opened.map((p) => p.name).join(', '));
  }
  addLeads(w.changed.filter((p) => p.tier !== 'B').map((p) => ({ ...p, why: 'page changed' })));
  const news = [...w.opened, ...w.changed], pending = load('changed.json', []).filter((c) => !news.some((n) => n.name === c.name));
  save('changed.json', [...news, ...pending].slice(0, 40));
  status.watch = `${w.read} read` + (w.opened.length ? `, ${w.opened.length} OPENED` : '') + (w.changed.length ? `, changed: ${w.changed.map((c) => c.name).join(', ')}` : '') + (w.errors.length ? `, failed: ${w.errors.join(' ; ')}` : '');
  log('collected', JSON.stringify(status));
  return status;
}

/** Leads wait here for the next quick check. One per name, the newest text. */
function addLeads(list) {
  if (!list.length) return;
  const now = Date.now(), names = new Set(list.map((l) => l.name));
  save('leads.json', [...list.map((l) => ({ at: now, ...l })), ...load('leads.json', []).filter((l) => !names.has(l.name) && now - l.at < 2 * DAY)].slice(0, 30));
}

function rank() {
  const now = Date.now();
  const scout = load('found.json', []).filter((o) => R.alive(o, now) && (!o.rolling || now - o.found < 45 * DAY));
  const rolling = cfg.watch.filter((w) => w.rolling).map((w) => ({ title: w.n, kind: w.k, org: w.org, url: w.apply || w.u, city: w.city, mode: '', rolling: true, note: w.note || '', src: 'watch', prize: 0, hosts: [] }));
  const done = load('done.json', []);
  const lists = ['luma', 'cerebralvalley', 'devpost', 'mlh'].map((n) => load(`last-${n}.json`, []));
  const opps = R.merge([scout, load('drops.json', []), ...lists, rolling], cfg, now).filter((o) => !done.some((d) => ` ${normName(o.title)} `.includes(` ${d} `)));
  const jobs = R.internships(radarJobs(), cfg, handled(), now);
  // Devpost and Cerebral Valley give no date, but what was not in their lists an hour ago is new. (Luma's search comes and
  // goes, and MLH lists an event long before one can apply, so for those two it would prove nothing.)
  const first = load('first.json', {});
  first.since ??= now;
  const all = [...opps, ...jobs].map((o) => {
    const name = `${normName(o.title)}|${o.start ? Math.round(o.start / DAY) : ''}`;
    o.first = first[o.url] = first[name] = Math.min(first[o.url] ?? now, first[name] ?? now);
    if (o.opened) o.opened = Math.min(o.opened, o.first); // a cover changed later does not make it new again
    else if (o.first > first.since && o.srcs.every((x) => x === 'devpost' || x === 'cerebralvalley')) o.opened = o.first;
    o.score = R.score(o, cfg, now); return o;
  }).sort((a, b) => b.score - a.score);
  save('first.json', first);
  return all;
}

const ago = (t) => { const h = (Date.now() - t) / HOUR; return h < 1 ? '<1h ago' : h < 48 ? `${Math.floor(h)}h ago` : `${Math.floor(h / 24)}d ago`; };
const money = (n) => (n >= 1e6 ? `$${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `$${Math.round(n / 1000)}K` : n ? `$${n}` : '');
function why(o) {
  if (o.kind === 'internship') { const d = Math.floor((Date.now() - o.opened) / DAY); return d < 1 ? 'Posted today' : d === 1 ? 'Posted yesterday' : `Posted ${d} days ago`; }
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
const slim = (o) => ({ id: createHash('sha1').update(o.url).digest('hex').slice(0, 10), ...names(o), short: short(o, 44), opened: o.opened || 0, posted: o.kind === 'internship' ? o.opened : 0, title: o.title.slice(0, 90), kind: o.kind, org: o.org || '', url: o.url, city: o.mode === 'online' ? 'Online' : (o.city || '').replace(/^San Francisco Bay Area$/, 'Bay Area').replace(/, (California|Calif|CA|USA?|United States)\b.*/, '').slice(0, 40), start: o.start || 0, deadline: o.deadline || 0, rolling: !!o.rolling, prize: ['hackathon', 'competition'].includes(o.kind) ? o.prize || 0 : 0, why: why(o).slice(0, 60), tier: o.t || o.tier || '', score: o.score, first: o.first });

function publish(all, status) {
  const now = Date.now(), old = load('top.json', {});
  const top = R.pick(all.filter((o) => o.score >= 40), 12).map(slim);
  const soon = all.filter((o) => o.deadline && o.deadline - now < 14 * DAY && o.score >= 55).sort((a, b) => a.deadline - b.deadline).slice(0, 8).map(slim);
  const fresh = all.filter((o) => o.opened > now - 3 * DAY && o.score >= 60).sort((a, b) => b.opened - a.opened).slice(0, 20).map(slim);
  const key = createHash('sha1').update(JSON.stringify([top, soon, fresh].map((l) => l.map(({ score, why, ...o }) => o)))).digest('hex');
  if (!has('dry') && key === old.key && now - old.at < 3 * HOUR) return; // nothing new to say
  const files = { 'top.json': JSON.stringify({ at: new Date(now).toISOString(), top, soon, fresh }), 'opps.json': JSON.stringify({ at: new Date(now).toISOString(), status, items: all.slice(0, 300).map((o) => ({ ...slim(o), srcs: o.srcs, evidence: o.evidence, seenAt: o.seenAt })) }) };
  if (has('dry')) { log('dry run, not published'); return; }
  const store = new DataStore({ dir: join(HOME, '.jobradar', 'opps-data'), remote: `https://github.com/${cfg.repo}.git`, branch: cfg.branch, log });
  store.ensure();
  for (let i = 0; i < 3; i++) { store.pull(); const r = store.publish(files, `opps ${new Date(now).toISOString().slice(0, 16)}`); if (!r.conflict) { save('top.json', { at: now, key, top, soon, fresh }); log('published', r.sha?.slice(0, 7), `${top.length} top, ${all.length} in all`); return; } }
  log('publish lost the race three times');
}

async function doX(force) {
  const state = load('x-state.json', {});
  let r;
  try { r = await readX(cfg, state, { log, force }); } catch (e) { r = { posts: [], note: 'failed: ' + e.message }; }
  save('x-state.json', state);
  const old = load('x-posts.json', []).filter((p) => Date.now() - Date.parse(p.at || 0) < 4 * DAY);
  save('x-posts.json', [...r.posts, ...old].slice(0, 300));
  // Luma links are looked up without Claude; the other announcements by or about a big name become leads.
  addLeads(r.posts.filter((p) => !p.links?.some((l) => /\/\/luma\.com\//.test(l)) && announces(p, cfg.hosts)).slice(0, 8)
    .map((p) => ({ name: `@${p.by}`, url: p.links?.[0] || p.url, page: p.url, text: `${p.at?.slice(0, 10)} ${p.text}`, why: 'post on X' })));
  if (!/not due|asleep/.test(r.note)) log('x:', r.note);
  return r.note;
}

async function keepFound(found) {
  const { keep, dropped } = await S.check(found);
  const old = load('found.json', []);
  // what an earlier check knew and this one does not say stays known
  const merged = keep.map((k) => { const o = old.find((x) => x.url === k.url); return o ? { ...k, opened: o.opened || k.opened, deadline: k.deadline || o.deadline, start: k.start || o.start, found: o.found } : k; });
  save('found.json', [...merged, ...old.filter((o) => !keep.some((k) => k.url === o.url))].slice(0, 400));
  return { keep, dropped };
}

/** A few hot leads, as soon as they come: at once when a flagship opens, otherwise when some have gathered. */
async function doQuick(force) {
  const leads = load('leads.json', []), s = load('quick.json', { runs: [] }), now = Date.now();
  const runs = s.runs.filter((t) => now - t < DAY), hot = leads.some((l) => l.why === 'just opened');
  if (!leads.length || (!force && (runs.length >= cfg.quick.perDay || (!hot && (leads.length < 2 || now - (runs.at(-1) || 0) < cfg.quick.minHours * HOUR))))) return;
  save('quick.json', { runs: [...runs, now] });
  const now12 = [...leads].sort((a, b) => (b.why === 'just opened') - (a.why === 'just opened') || b.at - a.at).slice(0, 12);
  const res = await S.runClaude(S.quickPrompt(now12), { minutes: 10 });
  const { keep, dropped } = await keepFound(res.found);
  const told = new Set(now12.map((l) => l.name));
  save('leads.json', load('leads.json', []).filter((l) => !told.has(l.name)));
  log(`quick check of ${now12.length} leads: ${keep.map((k) => k.title).join(' ; ') || 'nothing'} (${dropped.length} dropped, ${Math.round(res.ms / 1000)} s)`);
}

async function doScout() {
  const posts = load('x-posts.json', []).filter((p) => !p.told).sort((a, b) => (b.links?.length ? 1 : 0) - (a.links?.length ? 1 : 0) || b.likes - a.likes);
  const changed = load('changed.json', []);
  const res = await S.runClaude(S.prompt(cfg, { known: rank().filter((o) => o.kind !== 'internship'), changed, posts }));
  const { keep, dropped } = await keepFound(res.found);
  save('changed.json', load('changed.json', []).filter((c) => !changed.slice(0, 14).some((d) => d.name === c.name && d.at === c.at)));
  const told = new Set(posts.slice(0, 45).map((p) => p.url));
  save('x-posts.json', load('x-posts.json', []).map((p) => (told.has(p.url) ? { ...p, told: 1 } : p)));
  save('scout.json', { at: Date.now(), kept: keep.length, dropped, cost: res.cost, turns: res.turns });
  log(`scout: ${keep.length} kept, ${dropped.length} dropped, ${res.turns} turns, ${Math.round(res.ms / 1000)} s`);
  for (const d of dropped) log('  dropped', d);
}

/** One writer at a time: the LaunchAgent and a run by hand share the state. */
function lock() {
  const p = join(DIR, 'lock');
  for (let i = 0; i < 2; i++) {
    try { writeFileSync(p, String(process.pid), { flag: 'wx' }); process.on('exit', () => rmSync(p, { force: true })); return true; } catch { /* held */ }
    const pid = Number(readFileSync(p, 'utf8'));
    try { process.kill(pid, 0); return false; } catch { rmSync(p, { force: true }); }
  }
  return false;
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));

const status = { at: new Date().toISOString() };
if (cmd === 'x-login') process.exit((await login()) ? 0 : 1);
if (cmd !== 'show' && !lock()) { if (cmd !== 'auto') console.error('Another run is at work. Try again in a few minutes.'); process.exit(cmd === 'auto' ? 0 : 1); }
if (cmd === 'done') {
  const n = normName(process.argv.slice(3).filter((a) => !a.startsWith('--')).join(' '));
  if (n.length < 4) { console.error('Say which one, in a word or two of its title.'); process.exit(1); }
  save('done.json', [...new Set([...load('done.json', []), n])]); console.log(`"${n}" is left out from now on.`); publish(rank(), status);
} else if (cmd === 'x') await doX(has('force'));
else if (cmd === 'scout') { await doScout(); publish(rank(), status); }
else if (cmd === 'quick') { await doQuick(true); publish(rank(), status); }
else if (cmd === 'collect') { Object.assign(status, await collect()); publish(rank(), status); }
else if (cmd === 'auto') {
  status.x = await doX(false);
  Object.assign(status, await collect(false));
  publish(rank(), status); // what the collectors saw goes out first, then Claude looks closer
  try { await doQuick(false); } catch (e) { log('quick check failed:', e.message); }
  if (Date.now() - load('scout.json', { at: 0 }).at > 20 * HOUR && due('scout', 3)) { try { await doScout(); } catch (e) { status.scout = e.message; log('scout failed:', e.message); } }
  status.scout ??= new Date(load('scout.json', { at: 0 }).at).toISOString();
  publish(rank(), status);
} else {
  for (const o of R.pick(rank(), 16)) console.log(String(o.score).padStart(4), o.kind.padEnd(11), (o.t || ' ').padEnd(2), o.title.slice(0, 62).padEnd(63), (o.org || '').slice(0, 22).padEnd(23), (o.mode === 'online' ? 'Online' : o.city || '').slice(0, 20).padEnd(21), (o.opened ? 'opened ' + ago(o.opened) : '').padEnd(15), (o.deadline ? 'due ' + new Date(o.deadline - DAY / 2).toISOString().slice(0, 10) : o.rolling ? 'rolling' : '').padEnd(14), '|', why(o), '|', o.srcs.join('+'));
}
