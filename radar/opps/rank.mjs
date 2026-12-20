// Merge everything into one list, score it, and choose the few worth a glance.
// What counts is when one can apply: how lately it opened, then how soon it closes. The day of the event counts for nothing.

import { normName, cleanUrl, hostTier, isNear, DAY } from './lib.mjs';

const TIER_PTS = { S: 38, A: 22, B: 10 };

export function watchFor(o, cfg) {
  const n = ` ${normName(o.title)} `, squash = n.replace(/ /g, '');
  return cfg.watch.find((w) => { const x = normName(w.n); return x.length > 4 && (n.includes(` ${x} `) || squash.startsWith(x.replace(/ /g, ''))); });
}

/** Same event from several places → one entry. Facts checked by the scout win, then the most specific source. */
export function merge(lists, cfg, now = Date.now()) {
  const rankSrc = { scout: 0, luma: 1, cerebralvalley: 2, devpost: 3, mlh: 4 };
  const all = lists.flat().filter((o) => o && o.title && o.url).sort((a, b) => (rankSrc[a.src] ?? 9) - (rankSrc[b.src] ?? 9));
  const out = [], byUrl = new Map(), byName = new Map();
  for (const o of all) {
    const w = watchFor(o, cfg);
    const name = w ? `watch:${w.n}` : normName(o.title);
    const day = o.start ? Math.round(o.start / DAY) : 0;
    const url = cleanUrl(o.url);
    const twin = byUrl.get(url) || (byName.get(name) || []).find((p) => !day || !p.start || Math.abs(Math.round(p.start / DAY) - day) <= 2);
    if (twin) {
      for (const k of ['start', 'end', 'city', 'country', 'mode', 'deadline', 'org', 'note', 'tier', 'by']) if (!twin[k] && o[k]) twin[k] = o[k];
      if (o.opened) twin.opened = Math.min(twin.opened || Infinity, o.opened);
      twin.prize = Math.max(twin.prize || 0, o.prize || 0);
      twin.hosts = [...new Set([...(twin.hosts || []), ...(o.hosts || [])])];
      twin.srcs = [...new Set([...twin.srcs, o.src])];
      twin.closed ||= o.closed && o.src === 'luma'; twin.hs ||= o.hs;
      continue;
    }
    const x = { ...o, url, srcs: [o.src], watch: w || null };
    out.push(x); byUrl.set(url, x);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(x);
  }
  // a deadline written into the watchlist (read once on the official page) fills in what no feed carries
  for (const o of out) if (!o.deadline && o.watch?.deadline && Date.parse(o.watch.deadline) > now - 2 * DAY) o.deadline = Date.parse(o.watch.deadline);
  for (const o of out) if (o.watch?.apply) o.url = o.watch.apply;
  return out.filter((o) => alive(o, now));
}

export const alive = (o, now = Date.now()) => !o.closed && !o.hs
  && !(o.deadline && o.deadline < now) && !(o.start && o.start < now && o.kind !== 'internship')
  && (o.deadline || o.start || o.rolling || o.kind === 'internship' || o.opened > now - 21 * DAY);

export function score(o, cfg, now = Date.now()) {
  if (o.kind === 'internship') { o.t = o.t || ''; return o.base + fresh(o.opened, now) + soon(o.deadline, now); }
  let s = { hackathon: 30, fellowship: 40, residency: 40, program: 36, competition: 34, grant: 34 }[o.kind] ?? 18;
  const host = hostTier([o.title, o.org, o.by, ...(o.hosts || [])], cfg.hosts);
  const tiers = [o.watch?.t, o.tier, host?.tier].filter(Boolean).sort((a, b) => TIER_PTS[b] - TIER_PTS[a]);
  o.host = host?.name || ''; o.t = tiers[0] || '';
  s += TIER_PTS[tiers[0]] || 0;
  if (o.kind === 'hackathon') {
    if (o.mode === 'online') s -= 14;
    else if (isNear(o.city, cfg.near)) s += 12;
    else if (!(o.watch?.t === 'S' || (o.srcs?.includes('scout') && tiers[0] === 'S'))) s -= 28; // a flight only for a flagship, not for a company's local chapter
  }
  s += o.prize >= 100_000 ? 14 : o.prize >= 25_000 ? 10 : o.prize >= 5_000 ? 5 : 0;
  if (/hiring|recruit|interview/i.test(o.title)) s += 8;
  if (/\bAI\b|agent|robot|LLM|machine learning/i.test(o.title)) s += 4;
  if (o.srcs?.includes('scout')) s += 4;
  if (o.rolling && !o.deadline) s -= 12; // always there, so never urgent
  if (/meetup|series|monthly|weekly|info session|workshop|\blearn (how )?to\b|\blab\b|social|mixer|demo (day|night)/i.test(o.title)) s -= 14;
  if (!o.rolling && !(o.deadline && o.deadline < now + 30 * DAY) && !(o.opened > now - 14 * DAY)) s -= 14; // open for a while, nothing pressing
  // Being early pays most where many apply, so an unknown host gets less of it.
  const full = tiers[0] === 'S' || tiers[0] === 'A' || o.prize >= 25_000;
  const news = fresh(o.opened, now) || (o.found > now - DAY ? 8 : 0);
  return Math.round(s + news * (full ? 1 : 0.4) + soon(o.deadline, now));
}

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

/** The best open internships out of the job radar's own data. `skip(job)` hides what is already handled. */
export function internships(jobs, cfg, skip = () => false, now = Date.now()) {
  const out = [], perCo = new Map();
  for (const j of jobs) {
    if (j.st !== 'open' || !j.tr || !/us|remote|^$/.test(j.rg || '') || /phd|mba|ms/.test(j.dg || '')) continue;
    if (!/2027|^Summer$|^$/.test(j.s || '') || !j.k?.some((k) => ['swe', 'ai', 'quant'].includes(k)) || skip(j)) continue;
    if (/program manag|product manag|\btpm\b|\bdata analy|equipment|mechanic|electric|manufactur|process eng|cooling|thermal|supply|hardware|ph\.?d|master'?s|\bMBA\b|audit|tax|marketing|sales|technician|facilit|junior (software|developer)|jr\.? developer|analytics|design research|\bUX\b|content|legal|finance|recruit|high school/i.test(j.t)) continue;
    const at = j.pa || j.fs, age = (now - at) / DAY;
    if (age > 21) continue;
    const near = (j.l || []).find((l) => isNear(l, cfg.near)), where = near || (j.l || []).find((l) => !/canada|, (ON|BC|QC|AB)\b/i.test(l));
    if ((j.l || []).length && !where) continue;
    const base = (j.tr === 'S' ? 58 : 42) + (near ? 8 : 0) + (j.k.includes('ai') || /machine learning|\bAI\b|\bML\b|agent|robot/i.test(j.t) ? 6 : 0) + (/software|machine learning|\bML\b|research (eng|sci|intern)|\bAI (eng|res)|applied scien|forward deployed|quant|robotics/i.test(j.t) ? 8 : -6);
    out.push({ title: j.t, kind: 'internship', org: j.c, url: j.u, city: where || '', mode: '', opened: at, base, t: j.tr, srcs: ['radar'], prize: 0 });
  }
  out.sort((a, b) => (b.base + fresh(b.opened, now)) - (a.base + fresh(a.opened, now)) || b.opened - a.opened);
  return out.filter((o) => { const n = (perCo.get(o.org) || 0) + 1; perCo.set(o.org, n); return n <= 2; }).slice(0, 30);
}

/** Greedy by score, but a glance should not be four of the same thing. */
export function pick(list, n = 12) {
  const left = [...list].sort((a, b) => b.score - a.score), out = [];
  while (out.length < n && left.length) {
    const block = Math.floor(out.length / 4), row = out.slice(block * 4);
    const i = left.findIndex((o) => row.filter((p) => p.kind === o.kind).length < 2 && !out.some((p) => (p.org || p.title) === (o.org || o.title)));
    out.push(...left.splice(i < 0 ? 0 : i, 1));
  }
  return out;
}
