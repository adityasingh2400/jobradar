#!/usr/bin/env node
// Opportunity radar: hackathons, fellowships, residencies and programs, next to the job radar's internships.
//   node radar/opps/run.mjs auto        what the LaunchAgent runs every 10 minutes: whatever is due, then publish if it changed
//   node radar/opps/run.mjs collect     collectors only, then publish
//   node radar/opps/run.mjs cloud       the same on GitHub while this Mac sleeps (.github/workflows/opps.yml): no mail, no X, no Claude
//   node radar/opps/run.mjs x [--force] read the X searches now        x-login   sign in to X once, by hand
//   node radar/opps/run.mjs scout       run the Claude scout now            quick     check the waiting leads now
//   node radar/opps/run.mjs sweep       search without knowing the list, then count what the radar had missed (Saturdays, for the scout)
//   node radar/opps/run.mjs done "TreeHacks"   applied or not wanted: leave it out from now on (kept on this Mac)
//   node radar/opps/run.mjs read        read the postings at the top now: who may apply?
//   node radar/opps/run.mjs recall [file]      which of a list of things it should know does it miss?
//   node radar/opps/run.mjs show [--all] print today's ranking          --dry     never publish
// Published to the `opps` branch: top.json (small, for the widget) and opps.json (everything).

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DataStore } from '../store.mjs';
import * as http from '../lib/http.mjs';
import * as C from './collect.mjs';
import * as M from './sources.mjs';
import * as R from './rank.mjs';
import { readFits } from './fit.mjs';
import { readX, login } from './xweb.mjs';
import * as S from './scout.mjs';
import { DAY, announces, cleanUrl, linkKey, normName, postId } from './lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const cfg = JSON.parse(readFileSync(join(ROOT, 'config/opps.json'), 'utf8'));
const CLOUD = process.env.GITHUB_ACTIONS === 'true', HOME = process.env.HOME, DIR = process.env.OPPS_STATE || join(HOME, '.jobradar', 'opps-state');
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

/**
 * What he already applied to or dismissed. It stays on this Mac: it only decides what is left out.
 *   the tracker      his pipeline in the web app (a private repository)
 *   applied.json     what the application logs say, written here by the tool that files the applications
 *   done.json        what he waved off with `done`
 * Kept as fingerprints, which are enough to leave a thing out and say nothing to a reader. The cloud run gets the same
 * list as an encrypted repository secret.
 */
function handled() {
  const marks = new Set(CLOUD ? JSON.parse(process.env.OPPS_HANDLED || '[]') : ownHandled()), has = (s) => !!s && marks.has(R.mark(s));
  return {
    job: (j) => [j.id, linkKey(j.u), `${j.c}|${j.t}`.toLowerCase()].some(has),
    /** Is this company settled? Without the list nobody knows, and nothing changes. */
    dealt: (c) => !has('co:*') || has('co:' + R.coOf(c)),
    opp: (o) => [oppId(o), linkKey(o.url)].some(has) || [o.title, o.watch?.n].filter(Boolean).some((t) => R.namesIn(t).some(has)),
  };
}
function ownHandled() {
  if (due('tracker', 0.5)) try {
    const t = JSON.parse(run('gh', ['api', '-H', 'Accept: application/vnd.github.raw', 'repos/adityasingh2400/jobradar-tracker/contents/tracker.json']));
    const ids = new Set(Object.keys(t.dismissed || {})), titles = new Set();
    for (const i of Object.values(t.items || {})) if (i.status !== 'To Apply') { ids.add(i.jobId || i.id); ids.add(linkKey(i.link)); titles.add(`${i.company}|${i.title}`.toLowerCase()); }
    save('handled.json', { ids: [...ids], titles: [...titles] });
  } catch (e) { log('tracker not read, using the last copy:', e.message.slice(0, 80)); }
  const h = load('handled.json', { ids: [], titles: [] }), a = load('applied.json', { ids: [], names: [] });
  const names = [...load('done.json', []), ...(a.names || [])].filter((n) => n.length > 3);
  const cos = [...h.titles.map((t) => t.split('|')).filter(([, t]) => R.CORE.test(t || '')).map(([c]) => c), ...(a.cos || [])].map((c) => 'co:' + R.coOf(c));
  return [...new Set([...[...h.ids, ...a.ids, ...h.titles, ...cos, 'co:*'].filter(Boolean).map(R.mark), ...names.flatMap(R.nameMarks)])].sort();
}
/** Tells the cloud run what to leave out, when that changed. */
function shareHandled() {
  const body = JSON.stringify(ownHandled()), old = load('shared.json', {}), now = R.mark(body);
  if (old.mark === now || Date.now() - (old.at || 0) < HOUR / 2) return;
  try { execFileSync('gh', ['secret', 'set', 'OPPS_HANDLED', '--repo', cfg.repo], { input: body, timeout: 30_000, stdio: ['pipe', 'ignore', 'pipe'] }); save('shared.json', { mark: now, at: Date.now() }); } catch (e) { log('the cloud run was not told what is handled:', String(e.stderr || e.message).slice(0, 80)); }
}

/**
 * The job radar's postings. Its own working copy only counts while that runner is at work: on battery it pauses, GitHub
 * sweeps instead, and the copy on this Mac goes stale. Then the published list is read, at most every 20 minutes.
 */
async function freshJobs() {
  const own = join(HOME, '.jobradar', 'data', 'jobs.json'), copy = join(DIR, 'jobs.json');
  const age = (p) => (existsSync(p) ? Date.now() - statSync(p).mtimeMs : Infinity);
  if (age(own) < HOUR / 3) return own;
  if (age(copy) > HOUR / 3) try {
    const r = await fetch(`https://raw.githubusercontent.com/${cfg.repo}/data/jobs.json`, { signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const t = await r.text(); JSON.parse(t); writeFileSync(copy, t);
  } catch (e) { log('live job list not read:', e.message.slice(0, 80)); }
  return age(own) < age(copy) ? own : copy;
}
let jobsAt = '';
const radarJobs = () => (jobsAt && existsSync(jobsAt) ? JSON.parse(readFileSync(jobsAt, 'utf8')) : []);

/** all = every source in full. Otherwise only what is due: the big names and the flagship pages often, the long lists every 3 hours. */
async function collect(all = true) {
  const status = {}, cache = load('luma.json', {}), seen = load('luma-calendars.json', {}), jobs = [];
  if (!CLOUD && (all || due('mail', 1))) try { const m = JSON.parse(run('/usr/bin/python3', [join(ROOT, 'radar/opps/mail_links.py'), '4'])); status.mail = m.length; save('mail-links.json', m); } catch (e) { status.mail = 'failed: ' + e.message.slice(0, 80); }
  // Programs the CS department forwards to its undergraduates: each one is looked at once, by the next quick check.
  if (!CLOUD && (all || due('campus', 3))) try {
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
  if (full || due('luma', 0.5)) step('luma', !full, () => C.luma(cfg, { cache, links, quick: !full, seen }));
  if (full || due('cerebralvalley', 0.5)) step('cerebralvalley', false, () => C.cerebralValley(cfg));
  if (full || due('devpost', 1)) step('devpost', !full, () => C.devpost(cfg, full ? {} : { pages: 1 }));
  if (full) step('mlh', false, () => C.mlh(cfg));
  if (full) step('aisafety', false, () => M.aiSafety(cfg));
  if (all || due('apart', 6)) step('apart', false, () => M.sprints());
  if (all || due('hn', 12)) step('hn', false, () => M.hiring(cfg));
  if (all || due('conf', 24)) step('conf', false, () => M.conferences(cfg));
  if (all || due('contests', 12)) step('contests', false, () => M.contests(cfg));
  if (all || due('ucsb', 12)) step('ucsb', false, () => M.ucsb());
  const venues = load('openreview.json', {});
  if (all || due('openreview', 6)) step('openreview', false, () => M.workshops(cfg, { cache: venues }).finally(() => save('openreview.json', venues)));
  if (all || due('posts', 0.5)) jobs.push(M.postings(cfg).then((p) => { const old = load('posts.json', {}); for (const [k, v] of Object.entries(p)) if (v) old[k] = v; save('posts.json', old); status.posts = Object.values(p).filter((v) => v === 'open').length + ' open'; }));
  await Promise.all(jobs);
  if (all || due('lumacal', 1)) { step('lumacal', false, () => M.calendars(cfg, { seen })); await jobs.at(-1); } // after the search, which finds new calendars
  if (Object.keys(seen).length) save('luma-calendars.json', seen);
  for (const [k, v] of Object.entries(cache)) if (Date.now() - v.at > 40 * DAY) delete cache[k];
  if (jobs.length) save('luma.json', cache);

  const pages = load('pages.json', {}), w = await C.watchPages(cfg, pages);
  save('pages.json', pages);
  if (w.opened.length) {
    const now = Date.now();
    save('drops.json', [...w.opened.map((p) => { const x = cfg.watch.find((v) => v.n === p.name); return { title: x.n, kind: x.k, org: x.org, url: p.url, city: x.city, mode: x.city === 'Remote' ? 'online' : '', opened: now, deadline: p.deadline, start: p.start, note: 'Applications just opened', src: 'watch', prize: 0, hosts: [], tier: x.t }; }), ...load('drops.json', []).filter((d) => now - d.opened < 21 * DAY)]);
    addLeads(w.opened.map((p) => ({ ...p, why: 'just opened' })));
    log('JUST OPENED:', w.opened.map((p) => p.name).join(', '));
  }
  addLeads(w.changed.filter((p) => p.tier !== 'B').map((p) => ({ ...p, why: 'page changed' })));
  // A page that reads as open and is on no list: found that way when it was added, or missed since. One look settles it.
  const ask = R.unsure(cfg, pages, new Set(everything().map((o) => o.watch?.n).filter(Boolean))).sort((a, b) => (b.v || 0) - (a.v || 0)).slice(0, 4);
  if (ask.length) { for (const x of ask) pages[x.n].asked = Date.now(); save('pages.json', pages); addLeads(ask.map((x) => ({ name: x.n, url: x.apply || x.u, page: x.u, text: pages[x.n].sig?.replace(/\n/g, ' ').slice(0, 600) || '', why: 'page says open' }))); }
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

const LISTS = ['aisafety', 'openreview', 'lumacal', 'apart', 'hn', 'conf', 'contests', 'ucsb', 'luma', 'cerebralvalley', 'devpost', 'mlh'];
/** Every opportunity that is alive, from everywhere, one entry each: before anything he handled is taken out. */
function everything(now = Date.now()) {
  const scout = load('found.json', []).filter((o) => R.alive(o, now) && (!o.rolling || now - o.found < 45 * DAY));
  const pages = load('pages.json', {}), drops = load('drops.json', []).map((d) => ({ ...d, start: d.start || pages[d.title]?.start || null }));
  return R.merge([scout, drops, R.fromWatch(cfg, load('posts.json', {}), now, pages), R.boardPrograms(radarJobs(), cfg, () => false, now), ...LISTS.map((n) => load(`last-${n}.json`, []))], cfg, now);
}

function rank() {
  const now = Date.now(), mine = handled();
  const opps = everything(now).filter((o) => !mine.opp(o) && !(o.status === 'opens soon' && Date.parse(o.watch?.expect) > now));
  const have = new Set(opps.map((o) => postId(o.url)).filter(Boolean));
  const jobs = R.internships(radarJobs(), cfg, (j) => have.has(postId(j.u) || j.id) || mine.job(j), now, mine.dealt);
  // Devpost and Cerebral Valley give no date, but what was not in their lists an hour ago is new. (Luma's search comes and
  // goes, and MLH lists an event long before one can apply, so for those two it would prove nothing.)
  const first = load('first.json', {}), fits = load('fits.json', {});
  first.since ??= now; first.src ??= { devpost: first.since, cerebralvalley: first.since };
  const all = [...opps, ...jobs].map((o) => {
    const name = `${normName(o.title)}|${o.start ? Math.round(o.start / DAY) : ''}`;
    o.first = first[o.url] = first[name] = Math.min(first[o.url] ?? now, first[name] ?? now);
    for (const x of o.srcs) first.src[x] ??= now; // the first look at a source shows what is already there, not what is new
    if (o.opened) o.opened = Math.min(o.opened, o.first); // a cover changed later does not make it new again
    else if (o.first > Math.max(first.since, ...o.srcs.map((x) => first.src[x])) + HOUR && o.srcs.every((x) => ['devpost', 'cerebralvalley', 'aisafety', 'lumacal', 'apart'].includes(x))) o.opened = o.first;
    if (!o.watch) o.fit = fits[o.jid || o.url]; // what is on the watchlist was read by hand
    o.clash = o.fit?.from && o.kind === 'internship' ? { days: 60, month: o.fit.from } : R.clash(o, cfg);
    o.score = R.score(o, cfg, now); return o;
  }).filter((o) => o.score > 0).sort((a, b) => b.score - a.score);
  save('first.json', first);
  return all;
}

/** Before a posting from a job board makes the front page, its own text is read once: may an undergraduate apply at all? */
async function readTop(max) {
  // The job radar asks the same servers from this Mac all day: start from the pace it has learned, and respect its pauses.
  if (!CLOUD) try { http.loadRest(JSON.parse(readFileSync(join(HOME, '.jobradar', 'data', 'health.json'), 'utf8')).rest?.mac); } catch { /* no such runner here */ }
  const list = rank().filter((o) => o.jid && !o.watch), jobs = list.filter((o) => o.kind === 'internship').slice(0, 80), fits = load('fits.json', {});
  const r = await readFits([...jobs.slice(0, 15), ...list.filter((o) => o.kind !== 'internship'), ...jobs.slice(15)], fits, { grad: `${cfg.grad}-06`, end: (cfg.terms || []).map((t) => t[1]).find((d) => Date.parse(d) > Date.now() && /-0[56]-/.test(d)), max });
  save('fits.json', fits);
  const no = Object.values(fits).filter((f) => f.no).length;
  if (r.todo) log(`read ${r.read} of ${r.todo} postings; ${no} known are not for him`);
}

const ago = (t) => { const h = (Date.now() - t) / HOUR; return h < 1 ? '<1h ago' : h < 48 ? `${Math.floor(h)}h ago` : `${Math.floor(h / 24)}d ago`; };
const money = (n) => (n >= 1e6 ? `$${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `$${Math.round(n / 1000)}K` : n ? `$${n}` : '');
const dayOf = (t) => new Date(t).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
function why(o) {
  if (o.fit?.price) return o.fit.price;
  if (o.group) return `For ${o.group.replace(/^(neurodivergent)$/, '$1 people').replace(/^(skillbridge|military)$/, 'people leaving the military').replace(/^returnship$/, 'people coming back to work').replace(/^veteran$/, 'veterans')}`;
  if (o.later) return `Again on ${o.later.slice(0, 2).map(dayOf).join(' and ')}`;
  if (o.clash?.days > 21) return `Full time from ${o.clash.month || dayOf(o.start)}, during the quarter`;
  const facts = R.says(o.fit);
  if (o.kind === 'internship' && !o.note) { const d = Math.floor((Date.now() - o.opened) / DAY); return [d < 1 ? 'Posted today' : d === 1 ? 'Posted yesterday' : `Posted ${d} days ago`, o.fit?.pay].filter(Boolean).join(', '); }
  if (o.jid && !o.watch && facts.length) return facts.slice(0, 2).join(', ');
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
    t = `${o.org}: ${t.toLowerCase().startsWith(o.org.toLowerCase() + ' ') ? t.slice(o.org.length + 1) : t}`;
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
/** "SF", "California - San Francisco", "San Francisco, CA, USA" → "San Francisco" */
const town = (c = '') => c.replace(/^((office )?hub|California|Calif|CA|USA?|United States)\s*[-–]\s*/i, '').replace(/^\d+ [^,]+, ([A-Z][a-z]+( [A-Z][a-z]+)?), CA\b.*/, '$1').replace(/^SF\b.*/, 'San Francisco').replace(/^San Francisco Bay Area$/, 'Bay Area').replace(/, (California|Calif|CA|USA?|United States)\b.*/, '').slice(0, 40);
/** A sentence that only says the title again says nothing. */
const adds = (o) => { const t = new Set(normName(o.title).split(' ')); return normName(o.say).split(' ').filter((w) => w.length > 3 && !t.has(w)).length > 2; };
const oppId = (o) => createHash('sha1').update(o.url).digest('hex').slice(0, 10);
const slim = (o) => ({ id: oppId(o), ...names(o), short: short(o, 44), opened: o.opened || 0, posted: o.kind === 'internship' ? o.opened : 0, title: o.title.slice(0, 90), kind: o.kind, org: o.org || '', url: o.url, city: o.mode === 'online' ? 'Online' : town(o.city), start: o.start || 0, deadline: o.deadline || 0, rolling: !!o.rolling, prize: ['hackathon', 'competition'].includes(o.kind) ? o.prize || 0 : 0, why: why(o).slice(0, 60), tier: o.t || o.tier || '', score: o.score, first: o.first });

/** What to expect next, for the web page: a name, about when, and how that is known. */
const next = (listed) => R.expected(cfg, listed).map((w) => ({ name: w.n, kind: w.k, org: w.org || '', about: Date.parse(w.expect + 'T17:00:00Z'), say: w.say || '', url: w.apply || w.u, tier: w.t || '' }));

/** The last weekly test, for the page: how much of what a stranger found was here already? */
const sweepNote = () => { const s = load('sweeps.json', [])[0]; return s && { at: s.at, found: s.found, missed: s.missed.map((m) => m.title) }; };

function publish(all, status) {
  const now = Date.now(), old = load('top.json', {}), pages = load('pages.json', {});
  // A page that cannot be read for a day and a half is a blind spot: say so, or it looks like "nothing opened".
  const blind = cfg.watch.filter((w) => !w.nofetch && pages[w.n]?.err > 3 && now - (pages[w.n].ok || 0) > 1.5 * DAY).map((w) => w.n);
  const top = R.pick(all.filter((o) => o.score >= 40), 12).map(slim);
  const soon = all.filter((o) => o.deadline && o.deadline - now < 14 * DAY && o.score >= 55).sort((a, b) => a.deadline - b.deadline).slice(0, 8).map(slim);
  const fresh = all.filter((o) => o.opened > now - 3 * DAY && o.score >= 60).sort((a, b) => b.opened - a.opened).slice(0, 20).map(slim);
  const key = createHash('sha1').update(JSON.stringify([top, soon, fresh].map((l) => l.map(({ score, why, ...o }) => o)))).digest('hex');
  if (!has('dry') && key === old.key && now - old.at < HOUR) return; // nothing new to say (the hourly word tells the cloud that this Mac is awake)
  const files = { 'top.json': JSON.stringify({ at: new Date(now).toISOString(), top, soon, fresh }), 'opps.json': JSON.stringify({ at: new Date(now).toISOString(), by: CLOUD ? 'cloud' : 'mac', status, blind, sweep: sweepNote(), next: next(new Set(all.map((o) => o.watch?.n).filter(Boolean))), items: all.slice(0, 300).map((o) => ({ ...slim(o), say: (o.watch || (o.say && adds(o))) && o.say || undefined, mode: o.mode || undefined, note: o.note || undefined, srcs: o.srcs, evidence: o.evidence, seenAt: o.seenAt })) }) };
  if (has('dry')) { for (const [n, v] of Object.entries(files)) writeFileSync(join(DIR, `dry-${n}`), v); log('dry run, not published'); return; }
  const token = process.env.GITHUB_TOKEN, store = new DataStore({ dir: CLOUD ? join(DIR, '../opps-data') : join(HOME, '.jobradar', 'opps-data'), remote: `https://${CLOUD && token ? `x-access-token:${token}@` : ''}github.com/${cfg.repo}.git`, branch: cfg.branch, log });
  store.ensure();
  for (let i = 0; i < 3; i++) { store.pull(); const r = store.publish(files, `opps ${new Date(now).toISOString().slice(0, 16)}`); if (!r.conflict) { save('top.json', { at: now, key, top, soon, fresh }); log('published', r.sha?.slice(0, 7), `${top.length} top, ${all.length} in all`); return; } }
  log('publish lost the race three times');
}

/** The list as it was last published, by whichever machine. */
async function published() {
  try { const r = await fetch(`https://raw.githubusercontent.com/${cfg.repo}/${cfg.branch}/opps.json?${Math.floor(Date.now() / 60_000)}`, { signal: AbortSignal.timeout(20_000) }); return r.ok ? await r.json() : null; } catch { return null; }
}
/** In the cloud: go on from the published list. What the scout and the pages gave before stays known, with its dates. */
function goOn(last) {
  const first = load('first.json', {}), listed = (last?.items || []).filter((o) => o.url && o.kind !== 'internship');
  for (const o of listed) first[o.url] = Math.min(first[o.url] ?? Infinity, o.first || Date.now());
  first.since ??= Date.now(); save('first.json', first);
  save('found.json', listed.filter((o) => o.srcs?.includes('scout') || o.srcs?.join() === 'watch').map((o) => ({ title: o.title, kind: o.kind, org: o.org, url: o.url, start: o.start || null, city: o.city === 'Online' ? '' : o.city, mode: o.mode || '', deadline: o.deadline || null, opened: o.opened || null, rolling: o.rolling, prize: o.prize || 0, note: o.note || '', say: o.say || '', tier: o.tier || 'B', src: 'scout', hosts: [o.org], found: o.first, evidence: o.evidence, seenAt: o.seenAt })));
}
/** Back on the Mac: when did things open that the cloud saw first? */
function catchUp(last) {
  if (last?.by !== 'cloud') return;
  save('top.json', { ...load('top.json', {}), key: '' }); // the Mac knows more (mail, campus, X, the scout), so its list goes out now
  const first = load('first.json', {}), drops = load('drops.json', []), known = new Set([...drops.map((d) => linkKey(d.url)), ...load('found.json', []).map((d) => linkKey(d.url))]);
  for (const o of last.items || []) if (o.first) first[o.url] = Math.min(first[o.url] ?? Infinity, o.first);
  const more = (last.items || []).filter((o) => o.opened > Date.now() - 21 * DAY && o.srcs?.join() === 'watch' && !known.has(linkKey(o.url)));
  save('first.json', first);
  if (more.length) { save('drops.json', [...more.map((o) => ({ title: o.title, kind: o.kind, org: o.org, url: o.url, city: o.city, mode: o.mode || '', opened: o.opened, deadline: o.deadline || null, start: o.start || null, note: o.note || 'Applications just opened', src: 'watch', prize: 0, hosts: [], tier: o.tier })), ...drops]); log('opened while this Mac slept:', more.map((o) => o.title).join(', ')); }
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

async function keepFound(found, checked) {
  const { keep, dropped } = checked || await S.check(found);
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

/** Does the radar know this thing ({ n: name, u: link }), and where does it stand? */
function known() {
  const all = everything(), order = rank(), soon = R.expected(cfg, new Set()), jobs = radarJobs();
  return (w) => {
    const key = linkKey(w.u || ''), name = normName(w.n), entry = R.watchFor({ title: w.n, url: w.u || '' }, cfg) || cfg.watch.find((x) => key && linkKey(x.u) === key);
    const hit = all.find((o) => (key && linkKey(o.url) === key) || ` ${normName(o.title)} `.includes(` ${name} `) || o.watch?.n === w.n || (entry && o.watch?.n === entry.n)), i = hit ? order.findIndex((o) => o.url === hit.url) : -1;
    const next = !hit && soon.find((x) => x.n === w.n || x.n === entry?.n || normName(x.n).includes(name)), job = !hit && !next && jobs.find((j) => j.st === 'open' && (postId(w.u || '') ? j.id === postId(w.u) : j.u === w.u));
    return { hit, entry, say: hit ? (hit.status === 'opens soon' ? `expected ${entry?.expect || 'soon'}` : i < 0 ? 'known, already handled' : `number ${i + 1} of ${order.length}`) : next ? `expected ${next.expect}` : job ? 'in the job radar' : entry ? 'watched, not open' : '' };
  };
}

/** The test that matters: of the things a good radar should know, which does it have, where do they stand, and which are missing? */
function recall(file = join(ROOT, 'test/recall.json')) {
  const want = JSON.parse(readFileSync(file, 'utf8')).items, ask = known();
  let have = 0;
  for (const w of want) {
    const { hit, say } = ask(w);
    if (say) have++;
    console.log(`${(say || 'MISSING').padEnd(26)} ${w.n}${hit?.srcs ? '  [' + hit.srcs.join('+') + ']' : ''}`);
  }
  console.log(`\n${have} of ${want.length} known`);
}

/** The weekly test, by someone who does not know the list: what did the radar not have? That is added, and counted. */
async function doSweep() {
  const facts = cfg.watch.filter((w) => w.deadline || w.expect || w.open).sort((a, b) => (b.v || 0) - (a.v || 0));
  const res = await S.runClaude(S.sweepPrompt(cfg, { facts })), ask = known(), day = (t) => new Date(t - DAY / 2).toISOString().slice(0, 10);
  const { keep, dropped } = await S.check(res.found);
  const asked = keep.map((k) => ({ k, ...ask({ n: k.title, u: k.url }) })), missed = asked.filter((a) => !a.say).map((a) => a.k);
  // a date on a page that is not the date in the watchlist: someone has to look
  const differs = asked.filter((a) => a.entry?.deadline && a.k.deadline && Math.abs(Date.parse(a.entry.deadline) - a.k.deadline) > 1.5 * DAY).map((a) => `${a.entry.n}: we have ${day(Date.parse(a.entry.deadline))}, ${a.k.seenAt || a.k.url} says ${day(a.k.deadline)}`);
  await keepFound(null, { keep: asked.filter((a) => !a.say || a.hit).map((a) => a.k), dropped });
  const now = Date.now();
  save('sweeps.json', [{ at: now, found: keep.length, missed: missed.map((k) => ({ title: k.title, kind: k.kind, url: k.url, tier: k.tier, opened: k.opened, seenAt: k.seenAt })), differs, dropped }, ...load('sweeps.json', [])].slice(0, 30));
  save('scout.json', { at: now, kept: keep.length, dropped, cost: res.cost, turns: res.turns });
  log(`sweep: ${keep.length} found, ${keep.length - missed.length} of them known, ${missed.length} missed, ${dropped.length} dropped, ${res.turns} turns, ${Math.round(res.ms / 1000)} s`);
  for (const k of missed) log('  MISSED', k.tier, k.kind, k.title, k.url, k.opened ? `(open since ${day(k.opened + DAY / 2)})` : '');
  for (const d of differs) log('  DATE', d);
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
if (cmd !== 'x-login') jobsAt = await freshJobs();
if (cmd === 'x-login') process.exit((await login()) ? 0 : 1);
if (!['show', 'recall'].includes(cmd) && !lock()) { if (cmd !== 'auto') console.error('Another run is at work. Try again in a few minutes.'); process.exit(cmd === 'auto' ? 0 : 1); }
if (cmd === 'done') {
  const n = normName(process.argv.slice(3).filter((a) => !a.startsWith('--')).join(' '));
  if (n.length < 4) { console.error('Say which one, in a word or two of its title.'); process.exit(1); }
  save('done.json', [...new Set([...load('done.json', []), n])]); console.log(`"${n}" is left out from now on.`); publish(rank(), status);
} else if (cmd === 'recall') recall(process.argv[3]);
else if (cmd === 'read') await readTop(60);
else if (cmd === 'x') await doX(has('force'));
else if (cmd === 'scout') { await doScout(); publish(rank(), status); }
else if (cmd === 'sweep') { await doSweep(); publish(rank(), status); }
else if (cmd === 'quick') { await doQuick(true); publish(rank(), status); }
else if (cmd === 'collect') { Object.assign(status, await collect()); await readTop(60); publish(rank(), status); }
else if (cmd === 'cloud') {
  const last = await published(), age = (Date.now() - Date.parse(last?.at || 0)) / 60_000;
  if (!has('force') && age < (last?.by === 'cloud' ? 35 : 75)) { log(`${last.by === 'cloud' ? 'the last cloud run is' : 'the Mac is at work, last word'} ${Math.round(age)} minutes old`); process.exit(0); }
  goOn(last);
  Object.assign(status, await collect(false));
  await readTop(60);
  publish(rank(), status);
} else if (cmd === 'auto') {
  if (due('catchup', 0.5)) catchUp(await published());
  shareHandled();
  status.x = await doX(false);
  Object.assign(status, await collect(false));
  await readTop(12);
  publish(rank(), status); // what the collectors saw goes out first, then Claude looks closer
  try { await doQuick(false); } catch (e) { log('quick check failed:', e.message); }
  if (Date.now() - load('scout.json', { at: 0 }).at > 20 * HOUR && due('scout', 3)) { try { await (new Date().getDay() === 6 ? doSweep() : doScout()); } catch (e) { status.scout = e.message; log('scout failed:', e.message); } }
  status.scout ??= new Date(load('scout.json', { at: 0 }).at).toISOString();
  publish(rank(), status);
} else {
  for (const o of has('all') ? rank().slice(0, 120) : R.pick(rank(), 16)) console.log(String(o.score).padStart(4), o.kind.padEnd(11), (o.t || ' ').padEnd(2), o.title.slice(0, 62).padEnd(63), (o.org || '').slice(0, 22).padEnd(23), (o.mode === 'online' ? 'Online' : o.city || '').slice(0, 20).padEnd(21), (o.opened ? 'opened ' + ago(o.opened) : '').padEnd(15), (o.deadline ? 'due ' + new Date(o.deadline - DAY / 2).toISOString().slice(0, 10) : o.rolling ? 'rolling' : '').padEnd(14), '|', why(o), '|', o.srcs.join('+'));
}
