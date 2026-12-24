// Merge everything into one list, score it, and choose the few worth a glance.
// Three things count: where it leads (a program that feeds the labs beats a famous name that does not), whether one can
// apply right now, and how soon that ends. The day of the event counts for nothing. What leads somewhere and is still
// open stays near the top until it is handled: it does not sink because it has been open for a month.

import { createHash } from 'node:crypto';
import { normName, cleanUrl, linkKey, hostTier, isNear, DAY } from './lib.mjs';
import { normCompany, programKind, regionOf } from '../lib/classify.mjs';

const TIER_PTS = { S: 38, A: 22, B: 10 };
const BASE = { hackathon: 30, fellowship: 40, residency: 40, program: 36, competition: 34, grant: 34, workshop: 26, event: 8 };

export function watchFor(o, cfg) {
  const key = linkKey(o.url), same = key && cfg.watch.find((w) => (w.apply || w.post) && linkKey(w.apply || w.u) === key);
  if (same) return same;
  const n = ` ${normName(o.title)} `, squash = n.replace(/ /g, ''), said = cfg.watch.find((w) => w.match && new RegExp(w.match, 'i').test(n));
  if (said) return said;
  // the longest name wins: "Anthropic Fellows Program, ML Systems" before "Anthropic Fellows Program"
  return cfg.watch.filter((w) => { const x = normName(w.n); return x.length > 3 && (n.includes(` ${x} `) || (x.length > 6 && squash.startsWith(x.replace(/ /g, '')))); }).sort((a, b) => b.n.length - a.n.length)[0];
}

/**
 * What the watchlist itself knows to be open: a deadline ahead, a posting the board still serves, a program that is always
 * open. What a page merely seems to say is not enough (one says "apply" for years, another calls last year's round closed):
 * that starts a check, see `unsure`.
 */
export function fromWatch(cfg, posts = {}, now = Date.now(), pages = {}) {
  const open = (w) => (w.post ? posts[w.n] !== 'gone' && posts[w.n] : w.rolling || Date.parse(w.deadline) > now || (w.open && pages[w.n]?.st !== 'shut'));
  return cfg.watch.filter((w) => !(w.until && Date.parse(w.until) < now) && open(w)).map((w) => {
    const deadline = Date.parse(w.deadline) > now ? Date.parse(w.deadline) : null;
    return { title: w.title || w.n, kind: w.k, org: w.org, url: w.apply || w.u, city: w.city === 'Remote' ? '' : w.city, mode: w.city === 'Remote' ? 'online' : w.city ? 'in person' : '', start: w.start ? Date.parse(w.start + 'T17:00:00Z') : null, deadline, opened: w.opened ? Date.parse(w.opened) : null, rolling: !deadline && !w.open, note: w.note || '', say: w.say || '', src: 'watch', prize: 0, hosts: [] };
  });
}
/** Pages that read as open while nothing in the list says so: worth one careful look each, and again after two weeks. */
export const unsure = (cfg, pages, listed, now = Date.now()) => cfg.watch.filter((w) => !w.nofetch && pages[w.n]?.st === 'open' && !listed.has(w.n) && now - (pages[w.n].asked || 0) > 14 * DAY);
/** What should open in the coming months, going by last time. */
export const expected = (cfg, listed, now = Date.now()) => cfg.watch.filter((w) => w.expect && !listed.has(w.n) && Date.parse(w.expect) > now - 21 * DAY && Date.parse(w.expect) < now + 200 * DAY).sort((a, b) => a.expect.localeCompare(b.expect));

/** Same event from several places → one entry. The watchlist's own words win, then facts the scout checked, then the most specific source. */
export function merge(lists, cfg, now = Date.now()) {
  const rankSrc = { watch: 0, scout: 1, aisafety: 2, radar: 3, luma: 4, lumacal: 5, cerebralvalley: 6, apart: 7, openreview: 7, conf: 7, ucsb: 7, devpost: 8, contests: 8, mlh: 9 };
  const all = lists.flat().filter((o) => o && o.title && o.url).sort((a, b) => (rankSrc[a.src] ?? 9) - (rankSrc[b.src] ?? 9));
  const out = [], byUrl = new Map(), byName = new Map();
  for (const o of all) {
    const w = watchFor(o, cfg);
    const name = w ? `watch:${w.n}` : normName(o.title);
    const day = o.start ? Math.round(o.start / DAY) : 0;
    o.title = o.title.replace(/\s*\([^)]*\bcorrect(ion|ed)\b[^)]*\)/i, '');
    const url = cleanUrl(o.url), key = linkKey(o.url);
    const twin = byUrl.get(key) || (byName.get(name) || []).find((p) => !day || !p.start || w?.k === 'fellowship' || Math.abs(Math.round(p.start / DAY) - day) <= 2);
    if (twin) {
      for (const k of ['start', 'end', 'city', 'country', 'mode', 'deadline', 'org', 'note', 'say', 'tier', 'by', 'evidence', 'seenAt']) if (!twin[k] && o[k]) twin[k] = o[k];
      if (o.src === 'contests' && o.deadline) twin.deadline = Math.min(twin.deadline, o.deadline);
      if (twin.deadline) twin.rolling = false;
      if (o.opened) twin.opened = Math.min(twin.opened || Infinity, o.opened);
      twin.prize = Math.max(twin.prize || 0, o.prize || 0);
      twin.hosts = [...new Set([...(twin.hosts || []), ...(o.hosts || [])])];
      twin.srcs = [...new Set([...twin.srcs, o.src])];
      twin.closed ||= o.closed && o.src === 'luma'; twin.hs ||= o.hs;
      byUrl.set(key, twin);
      continue;
    }
    const x = { ...o, url, srcs: [o.src], watch: w || null };
    out.push(x); byUrl.set(key, x);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(x);
  }
  for (const o of out) {
    // a deadline written into the watchlist (read once on the official page) fills in what no feed carries
    if (!o.deadline && o.watch?.deadline && Date.parse(o.watch.deadline) > now - 2 * DAY) o.deadline = Date.parse(o.watch.deadline);
    if (o.watch?.apply) o.url = o.watch.apply;
    for (const k of ['note', 'say']) if (o.watch?.[k]) o[k] = o.watch[k];
  }
  // the same event on several dates is one line: the next date, and when it comes again
  const series = new Map();
  for (const o of out.filter((o) => !o.watch && o.start && alive(o, now) && ['hackathon', 'event', 'workshop'].includes(o.kind)).sort((a, b) => a.start - b.start)) {
    const n = normName(o.title.replace(/#\s?\d+/g, ' ')), k = `${n}|${normName(o.org)}`, one = series.get(k); // "Weekend Build #2"
    if (!o.org && n.split(' ').length < 3) continue; // "AI hackathon" by nobody in particular can be two different ones
    if (one) { one.later = [...(one.later || []), o.start]; o.closed = true; } else series.set(k, o);
  }
  return out.filter((o) => alive(o, now));
}

export const alive = (o, now = Date.now()) => !o.closed && !o.hs
  && !(o.deadline && o.deadline < now) && !(o.start && o.start < now && o.kind !== 'internship' && !(o.deadline > now))
  && !(o.watch?.until && Date.parse(o.watch.until) < now)
  && !!(o.deadline || o.start || o.rolling || o.kind === 'internship' || o.opened > now - 21 * DAY);

export function score(o, cfg, now = Date.now()) {
  const v = o.watch?.v || 0;
  if (o.kind === 'internship') {
    o.t = o.t || o.watch?.t || '';
    const base = o.base ?? (o.watch ? 58 : 36) + (isNear(o.city, cfg.near) ? 8 : 0);
    return Math.round(base + v + fresh(o.opened, now) * (!o.t ? 0.4 : o.heard ? 0.5 : o.t === 'A' && !o.watch ? 0.7 : 1) + soon(o.deadline, now) + unfit(o));
  }
  let s = (BASE[o.kind] ?? 18) + v + Math.max(0, ...(o.srcs || []).map((x) => cfg.boost?.[x] || 0));
  const host = hostTier([o.title, o.org, o.by, ...(o.hosts || [])], cfg.hosts);
  const tiers = (o.watch?.t ? [o.watch.t] : [o.tier, host?.tier]).filter(Boolean).sort((a, b) => TIER_PTS[b] - TIER_PTS[a]);
  // what a stranger's list calls S is checked against the names above: only the watchlist or a known host makes an S
  o.host = host?.name || ''; o.t = tiers[0] === 'S' && !(o.watch?.t === 'S' || host?.tier === 'S') && !o.srcs?.includes('scout') ? 'A' : tiers[0] || '';
  s += (TIER_PTS[o.t] || 0) * (o.kind === 'competition' ? 0.5 : 1); // a big name on a contest is not a big name looking at you
  const near = isNear(o.city, cfg.near);
  if (o.kind === 'hackathon') {
    if (o.mode === 'online') s -= v ? 0 : 14;
    else if (near) s += 12;
    else if (!(o.watch?.t === 'S' || (o.srcs?.includes('scout') && o.t === 'S'))) s -= 28; // a flight only for a flagship, not for a company's local chapter
  } else if (near && o.kind !== 'event') s += 6;
  else if (abroad(o)) s -= 30;
  s += o.prize >= 100_000 ? 14 : o.prize >= 25_000 ? 10 : o.prize >= 5_000 ? 5 : 0;
  if (o.kind === 'competition' && !v) s -= 10; // big prizes, but thousands enter and few are hired from one
  if (/hiring|recruit|interview/i.test(o.title)) s += 8;
  if (/\bAI\b|agent|robot|LLM|machine learning/i.test(o.title)) s += 4;
  if (/ambassador|campus lead|student rep/i.test(`${o.title} ${o.note || ''}`)) s -= 14; // a badge, not a door
  if (o.rolling && !o.deadline && !v) s -= 12; // always there, so never urgent
  if (o.kind !== 'event' && /meetup|series|monthly|weekly|info session|workshop\b(?!\))|\blearn (how )?to\b|\blab\b|social|mixer|demo (day|night)/i.test(o.title) && !v) s -= 14;
  if (!v && o.kind !== 'event' && !o.rolling && !(o.deadline && o.deadline < now + 30 * DAY) && !(o.opened > now - 14 * DAY)) s -= 14; // open for a while, nothing pressing
  // Being early pays most where many apply, so an unknown host gets less of it.
  const full = o.t === 'S' || o.t === 'A' || o.prize >= 25_000;
  const news = o.kind === 'event' || o.kind === 'workshop' ? 0 : fresh(o.opened, now) || (o.found > now - DAY ? 8 : 0);
  if (o.status === 'opens soon') s -= 30; // nothing to do yet
  if (o.fit?.under && o.kind !== 'internship') s += 10; // it says in so many words that he may
  return Math.round(s + news * (full ? 1 : 0.4) + soon(o.deadline, now) + unfit(o));
}

/** A fingerprint: enough to recognise a thing, not to read it. */
export const mark = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);
/** A kept name matches a title that has it as whole words ("=mats") or begins with it written together ("^treehacks20"). */
export const nameMarks = (n) => [mark('=' + n), ...(n.length > 8 ? [mark('^' + n.replace(/ /g, ''))] : [])];
export function namesIn(title) {
  const w = normName(title).split(' ').filter(Boolean), all = w.join(''), out = [];
  for (let i = 0; i < w.length; i++) for (let j = i + 1; j <= w.length; j++) out.push('=' + w.slice(i, j).join(' '));
  for (let n = 7; n <= all.length; n++) out.push('^' + all.slice(0, n));
  return out;
}

/** What a posting says of itself, in a few words: "12 weeks", "$7,500 a month", … */
export const says = (f) => [f?.len, f?.pay, f?.part && 'part time possible', f?.under && 'undergraduates welcome'].filter(Boolean);

/** What the posting itself asks for (fit.mjs) and what the school year allows: open, not open, or only at a price. */
const unfit = (o) => (o.fit?.no ? -200 : 0) + (o.fit?.price || o.group ? -30 : 0) + (!o.clash ? 0 : o.clash.days > 21 ? -30 : -4);

/** A full-time program in person that starts while school is on: how many days of the term are left then. */
export function clash(o, cfg) {
  if (!o.start || o.mode === 'online' || o.watch?.part || !['fellowship', 'residency', 'program', 'internship'].includes(o.kind) || /part-time/i.test(o.note || '')) return null;
  const term = (cfg.terms || []).find(([a, b]) => o.start >= Date.parse(a) && o.start < Date.parse(b));
  return term ? { days: Math.ceil((Date.parse(term[1]) - o.start) / DAY), end: term[1] } : null;
}

const abroad = (o) => o.mode !== 'online' && /\b(UK|England|London|Cambridge, UK|Oxford|Germany|France|Portugal|Czech|China|Beijing|Singapore|Korea|Seoul|India|Canada|Montr|Toronto|Australia|Asia|Europe|Tokyo|Japan)\b/i.test(o.city || '');

/** Just opened is worth the most: applying on the first day is the edge. */
export function fresh(t, now) {
  if (!t) return 0;
  const h = (now - t) / 3_600_000;
  return h <= 8 ? 34 : h <= 24 ? 28 : h <= 72 ? 18 : h <= 168 ? 9 : h <= 336 ? 3 : 0;
}

function soon(t, now) {
  if (!t) return 0;
  const d = (t - now) / DAY;
  return d < 0 ? 0 : d <= 1.5 ? 28 : d <= 3 ? 14 : d <= 7 ? 10 : d <= 14 ? 5 : 0;
}

const AIM = /\bagent(s|ic)?\b|\bRL\b|reinforcement|\bevals?\b|research engineer|forward deployed|\b(AI|ML|machine learning) (research|engineer|software|platform|infra)|machine learning|\bLLMs?\b|robotics software|(software|backend|full.?stack|product) (engineer|develop)/i;
const OFF = /with \w+ university|research park|graduate level|animator|optical|(product|business|operations|operational|financial|risk) analy|patholog|bioanaly|project manag|wet lab|clinical|product engineering|business systems|sourcing|new grad|research scien(tist|ce)|program manag|product manag|\btpm\b|\bdata analy|equipment|mechanic|electric|manufactur|process eng|cooling|thermal|supply|hardware|ph\.?d|master'?s|\bMBA\b|audit|tax|marketing|sales|technician|facilit|junior (software|developer)|jr\.? developer|analytics|design research|\bUX\b|content|legal|finance|recruit|high school/i;
const GRADS = (t) => /\bgraduate\b/i.test(t) && !/undergrad|bachelor|\bBS\b/i.test(t); // "Graduate AI and GPU Research Intern"
const SIDE = /thin film|memory test|risk manag|chemist|biolog|synthesis|optics|photonic|wet lab|validation|verification|steering|chassis|\bGTM\b|business (systems|process|operations)|materials|quality|test eng|\bERP\b|support|compliance|policy/i; // real, but not what one would drop everything for

const sameRole = (t) => [...new Set(normName(t).split(' '))].filter((w) => !/^(intern|internship|summer|fall|start|usa?|bs|ms|program|and|of|rising|senior|junior|undergrad|undergraduate|students?)$/.test(w)).sort().join(' ');
const LISTED = /jobright\.ai|vansh\.nyc|linkedin\.com|simplify\.jobs/, LISTS = /^(simplify|vansh|jobright|linkedin|speedy)/; // other people's lists, not the company's own board
/** Postings that a list still repeats after the company, whose own board we read, has taken them down. */
function zombies(jobs, now) {
  const own = (j) => !LISTED.test(j.u), co = (j) => normCompany(j.c).slice(0, 7), read = new Set(), shut = new Set(); // "Five Rings", "Five Rings Capital"
  for (const j of jobs) {
    const src = Object.entries(j.src || {});
    if (src.some(([k, v]) => !LISTS.test(k) && v.o && now - v.ls < 3 * DAY)) read.add(co(j));
    if (j.st !== 'open' && own(j) && src.every(([, v]) => !v.o)) shut.add(`${co(j)}|${sameRole(j.t)}`);
  }
  return (j) => !own(j) && read.has(co(j)) && shut.has(`${co(j)}|${sameRole(j.t)}`);
}
/** One posting can be on two sites of the same company (Slack's and Salesforce's): its number is the same. */
const reqOf = (u) => (u.match(/^https:\/\/([\w-]+)\.wd\d+\.myworkdayjobs\.com\/.*_([A-Z]*-?\d{4,})(-\d+)?(?:\/|\?|$)/) || []).slice(1, 3).join(':');

/** The kind of work this is about. */
export const CORE = /software|machine learning|\bML\b|research (eng|intern)|\bAI (eng|res)|applied scien|forward deployed|quant|robotics|full.?stack|backend|infrastructure/i;
/** One company, however it writes itself: "Palantir", "Palantir Technologies". */
export const coOf = (c) => normCompany(c || '').slice(0, 7).replace(/^cobot$/, 'collabo').replace(/^kaon$/, 'echoneu');

/**
 * The best open internships out of the job radar's own data. `skip(job)` hides what is already handled, `dealt(company)`
 * says which companies are settled and need no second look at an older opening.
 */
export function internships(jobs, cfg, skip = () => false, now = Date.now(), dealt = () => true) {
  const out = [], perCo = new Map(), ever = new Set((cfg.evergreen || []).map((n) => n.toLowerCase())), gone = zombies(jobs, now);
  for (const j of jobs) {
    if (j.st !== 'open' || j.k?.includes('prog') || !/us|^remote$|^$/.test(j.rg || '') || // "remote" next to Berlin alone means Germany
      /phd|mba|ms/.test(j.dg || '')) continue;
    const direct = Object.keys(j.src || {}).some((k) => !LISTS.test(k)); // on its own job board, not only in other people's lists
    // From these few, and from the biggest names that are not settled, an opening counts for as long as it is open.
    const look = j.tr === 'S' && direct && !j.uv && CORE.test(j.t) && !dealt(j.c), stays = look || ever.has((j.c || '').toLowerCase());
    const town = cfg.town?.length && (j.l || []).find((l) => isNear(l, cfg.town)); // close to campus: possible during school
    // a small company with no name yet still counts when the work is exactly his, near home, and on its own job board
    const aimed = !j.tr && !stays && !town && !j.uv && AIM.test(j.t) && direct && (j.l || []).some((l) => isNear(l, cfg.near));
    if (!j.tr && !stays && !town && !aimed) continue;
    if (!/2027|^Summer$|^$/.test(j.s || '') || !j.k?.some((k) => ['swe', 'ai', 'quant'].includes(k)) || skip(j) || gone(j)) continue;
    if (OFF.test(j.t) || GRADS(j.t)) continue;
    if (!town && /^(winter|spring) 2027$/i.test(j.s || '')) continue; // full time while school is on
    const known = j.lv || j.pa || (j.b ? 0 : j.fs), at = known || j.fs, age = (now - at) / DAY;
    if (age > (town ? 120 : 21) && !(stays && (/^Summer 2027$|^$/.test(j.s || '') || (look && j.s === 'Summer' && age < 240)))) continue;
    const near = (j.l || []).find((l) => isNear(l, cfg.near)), where = town || near || (j.l || []).find((l) => regionOf(l) === 'us') || (j.l || []).find((l) => !/canada|, (ON|BC|QC|AB)\b/i.test(l));
    if ((j.l || []).length && !where) continue;
    const core = CORE.test(j.t);
    const base = (j.tr === 'S' || stays ? 58 : j.tr ? 42 : town ? 34 : 30) + (town ? 10 : near ? 8 : 0) + (j.k.includes('ai') || /machine learning|\bAI\b|\bML\b|agent|robot/i.test(j.t) ? 6 : 0) + (SIDE.test(j.t) ? -18 : core ? 8 : -6) + (/\b(iOS|Android)\b/.test(j.t) ? -6 : 0) + (age > 300 ? -14 : 0) + (j.uv ? -8 : 0); // a posting that has been up for a year may never be read
    out.push({ title: j.t, kind: 'internship', org: j.c, url: j.u, city: where || '', mode: '', opened: known || null, base, heard: !j.hd, jid: j.id, board: j.src?.gh?.i?.replace(/^gh:/, ''), t: j.tr || (stays ? 'S' : town ? 'A' : ''), srcs: ['radar'], prize: 0, note: j.uv ? `Last seen open ${new Date(j.uv).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}, their site is not answering` : town ? `In ${town.split(',')[0]}, close to campus` : age > 21 ? `Open since ${new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(age > 300 ? { year: 'numeric' } : {}), timeZone: 'UTC' })}` : known ? '' : 'Open now' });
  }
  out.sort((a, b) => (b.base + fresh(b.opened, now)) - (a.base + fresh(a.opened, now)) || (b.opened || 0) - (a.opened || 0));
  // "GTM AI Engineer Intern" and "2027 Intern - GTM AI Engineer Intern" are one role. One he handled at one address does
  // not come back when a list has it under another.
  const cos = new Set(out.map((o) => coOf(o.org)));
  const roles = new Set(jobs.filter((j) => cos.has(coOf(j.c)) && skip(j)).map((j) => `${coOf(j.c)}|${sameRole(j.t)}`));
  const kept = new Map(), detour = (u) => LISTED.test(u) || /workatastartup\.com/.test(u);
  return out.filter((o) => {
    const co = coOf(o.org), role = `${co}|${sameRole(o.title)}`, req = reqOf(o.url), twin = kept.get(role);
    if (twin && detour(twin.url) && !detour(o.url)) Object.assign(twin, { url: o.url, jid: o.jid, board: o.board }); // the link goes to the company's own page
    if (roles.has(role) || (req && roles.has(req))) return false;
    roles.add(role).add(req); kept.set(role, o);
    const n = (perCo.get(co) || 0) + 1; perCo.set(co, n); return n <= 2;
  }).slice(0, 90);
}

/** Fellowships, residencies and research programs from the same boards: what the job radar threw away until 2026-12-24. */
export function boardPrograms(jobs, cfg, skip = () => false, now = Date.now()) {
  const out = [];
  for (const j of jobs) {
    const kind = programKind(j.t);
    if (j.st !== 'open' || !kind || /phd|mba|ms/.test(j.dg || '') || skip(j)) continue;
    const near = (j.l || []).find((l) => isNear(l, cfg.near)), us = /us|remote|^$/.test(j.rg || '');
    if (!us && !near) continue;
    if (j.s && !/2027|^Summer$/.test(j.s)) continue;
    const known = j.lv || j.pa || (j.b ? 0 : j.fs);
    out.push({ title: j.t.toLowerCase().includes(j.c.toLowerCase()) ? j.t : `${j.c}: ${j.t}`, kind, org: j.c, url: j.u, start: null, end: null, city: near || (j.l || []).find((l) => /us|remote|united states/i.test(l)) || (j.l || [])[0] || '', country: 'US', mode: '', deadline: null, opened: known || null, rolling: true, prize: 0, src: 'radar', jid: j.id, hosts: [], tier: j.tr || 'B', note: 'On its own job board', say: '', group: (j.t.match(/\b(neurodivergent|veterans?|skillbridge|military|returnship|women)\b/i) || [])[1]?.toLowerCase() });
  }
  // one line per program, however many cities or teams it is posted for: "AIML Resident - Siri Speech", "AIML Resident - …"
  const seen = new Map();
  for (const o of out.sort((a, b) => (b.opened || 0) - (a.opened || 0))) {
    const k = `${o.org}|${normName(o.title.split(/\s[-–—]\s|,\s|\s\(/)[0]).replace(/\b(ml|ai|research|researcher)\b/g, '')}`, one = seen.get(k);
    if (!one) { seen.set(k, o); continue; }
    o.drop = true; one.teams = (one.teams || 1) + 1; one.note = `${one.teams} teams are looking`; one.title = one.title.split(/\s[-–—]\s/)[0];
  }
  return out.filter((o) => !o.drop);
}

/** Greedy by score, but a glance should not be four of the same thing. */
export function pick(list, n = 12) {
  const left = [...list].sort((a, b) => b.score - a.score), out = [];
  while (out.length < n && left.length) {
    const block = Math.floor(out.length / 4), row = out.slice(block * 4);
    const i = left.findIndex((o) => row.filter((p) => p.kind === o.kind).length < 2 && !out.some((p) => (p.org || p.title) === (o.org || o.title) && (p.kind === o.kind || !p.org)));
    out.push(...left.splice(i < 0 ? 0 : i, 1));
  }
  return out;
}
