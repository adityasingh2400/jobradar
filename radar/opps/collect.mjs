// Collectors: each returns a list of public opportunities in one shape.
//   { title, kind, org, url, start, end, city, mode, deadline, opened, prize, note, src, hosts[], closed }
// `opened` is when one could first apply, as well as the source lets us tell; null when it does not.
// Times are ms. Nothing here needs a login; a collector that fails is reported and the others go on.

import * as http from '../lib/http.mjs';
import { cleanUrl, prizeOf, highSchoolOnly, deadlineOf, hostTier, isHack, isProgram, isNear, normName, pageState, DAY, startOf } from './lib.mjs';
import { renderText, textOf } from './render.mjs';

http.setHostLimit('api.lu.ma', 3);
const ms = (s) => { const t = s ? Date.parse(s) : NaN; return Number.isFinite(t) ? t : null; };
const docText = (n) => !n || typeof n !== 'object' ? '' : (n.text || '') + (n.content || []).map(docText).join('') + (/paragraph|heading|item/.test(n.type || '') ? '\n' : '');

// ---------- Luma: where most event links shared on X and LinkedIn lead ----------
export function lumaItem(e, { text = '', made = 0 } = {}) {
  const v = e.event, g = v.geo_address_info || {};
  const online = v.location_type !== 'offline';
  return {
    title: v.name.replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, '').replace(/\s+/g, ' ').trim(),
    kind: isHack(v.name) ? 'hackathon' : isProgram(v.name) ? (/residen/i.test(v.name) ? 'residency' : 'program') : 'other',
    org: (e.calendar?.name && e.calendar.name !== 'Personal' ? e.calendar.name : e.hosts?.[0]?.name) || '',
    url: cleanUrl('https://luma.com/' + v.url), start: ms(v.start_at), end: ms(v.end_at),
    city: online ? '' : g.city_state || g.city || '', country: g.country_code || (online ? '' : '?'), mode: online ? 'online' : 'in person',
    deadline: deadlineOf(text, Date.now()), opened: made || null, prize: prizeOf(text), note: '', src: 'luma',
    hosts: [e.calendar?.name, ...(e.hosts || []).map((h) => h.name)].filter((n) => n && n !== 'Personal'),
    hs: highSchoolOnly(v.name + '\n' + text), guests: e.guest_count || 0,
    closed: !!e.registration_availability && !/open|available|waitlist/i.test(e.registration_availability),
  };
}

/** Luma does not say when a page went up, but its cover does: the upload date of the image. Stock covers say nothing. */
async function coverDate(u) {
  if (!u || /gallery|stock|event-defaults/i.test(u)) return 0;
  try { return Date.parse((await fetch(u, { method: 'HEAD', signal: AbortSignal.timeout(8000) })).headers.get('last-modified')) || 0; } catch { return 0; }
}

/** `quick` asks only for hackathons near home and the big names: cheap enough for every half hour. */
export async function luma(cfg, { cache, links = [], quick = false, seen = {} }) {
  const found = new Map();
  const jobs = [];
  for (const [lat, lon] of quick ? [cfg.geos[0], cfg.geos[2]] : cfg.geos) for (const q of quick ? ['hackathon', 'fellowship'] : cfg.lumaQueries) jobs.push([q, lat, lon]);
  for (const c of quick ? cfg.companies.slice(0, 18) : cfg.companies) jobs.push([`${c} hackathon`, ...cfg.geos[0]]);
  const res = await http.mapLimit(jobs, 4, ([q, lat, lon]) => http.json(`https://api.lu.ma/discover/get-paginated-events?query=${encodeURIComponent(q)}&pagination_limit=50&geo_latitude=${lat}&geo_longitude=${lon}`));
  const bad = res.filter((r) => !r.ok);
  if (bad.length > jobs.length / 2) throw new Error(`Luma search failing: ${bad[0].error.message}`);
  for (const r of res) for (const e of (r.ok && r.value.entries) || []) if (e.event?.visibility === 'public') {
    found.set(e.event.api_id, e);
    // a calendar that belongs to a big name is worth reading in full from now on (sources.mjs, calendars)
    const c = e.calendar, t = c?.api_id && c.name && c.name !== 'Personal' && hostTier([c.name], cfg.hosts);
    if (t) seen[c.api_id] = { n: c.name, t: t.tier, at: Date.now() };
  }
  let keep = [...found.values()].filter((e) => {
    const g = e.event.geo_address_info || {};
    if (!isHack(e.event.name) && !isProgram(e.event.name)) return false;
    return e.event.location_type !== 'offline' || g.country_code === 'US' || (!g.country_code && isNear(g.city_state || '', cfg.near));
  });
  const slugs = new Set(keep.map((e) => e.event.url));
  // Event pages linked from his mail or the X collector: looked up one by one, public ones only.
  const extra = [...new Set(links.map(cleanUrl).filter((u) => /^https:\/\/luma\.com\/[\w-]{4,}$/.test(u || '')).map((u) => u.split('/').pop()))].filter((s) => !slugs.has(s));
  const look = async (slug) => {
    const hit = cache[slug];
    if (hit && Date.now() - hit.at < 2 * DAY) { if (hit.e && hit.made === undefined) hit.made = await coverDate(hit.e.event.cover_url); return hit; }
    const d = (await http.json(`https://api.lu.ma/url?url=${encodeURIComponent(slug)}`)).data;
    if (!d?.event) return (cache[slug] = { at: Date.now(), none: true });
    const made = hit?.made ?? await coverDate(d.event.cover_url);
    return (cache[slug] = { at: Date.now(), made, text: docText(d.description_mirror).slice(0, 6000), e: { event: d.event, calendar: { name: d.calendar?.name }, hosts: (d.hosts || []).map((h) => ({ name: h.name })), guest_count: d.guest_count, registration_availability: d.registration_availability } });
  };
  const linked = await http.mapLimit(extra.slice(0, 80), 3, look);
  keep = keep.concat(linked.filter((r) => r.ok && r.value.e?.event?.visibility === 'public' && (isHack(r.value.e.event.name) || isProgram(r.value.e.event.name))).map((r) => r.value.e));
  const full = await http.mapLimit(keep, 3, (e) => look(e.event.url));
  return keep.map((e, i) => lumaItem(e, full[i].ok ? full[i].value : {}));
}

// ---------- MLH season ----------
export async function mlh(cfg) {
  const y = new Date().getFullYear() + (new Date().getMonth() >= 6 ? 1 : 0);
  const html = await http.text(`https://www.mlh.com/seasons/${y}/events`);
  const m = html.match(/<script[^>]*data-page[^>]*>([\s\S]*?)<\/script>/);
  const list = m && JSON.parse(m[1]).props?.upcomingEvents;
  if (!Array.isArray(list)) throw new Error('MLH page layout changed');
  return list.filter((e) => e.region === 'AMER' || e.formatType !== 'physical').map((e) => ({
    title: e.name, kind: 'hackathon', org: e.organizationName || '', url: cleanUrl(e.websiteUrl) || `https://www.mlh.com${e.url}`,
    start: ms(e.startsAt), end: ms(e.endsAt), city: e.formatType === 'physical' ? e.location : '', country: e.venueAddress?.country || '',
    mode: e.formatType === 'physical' ? 'in person' : 'online', deadline: null, prize: 0, note: '', src: 'mlh', hosts: [],
  }));
}

// ---------- Devpost ----------
export async function devpost(cfg, { pages = 14 } = {}) {
  const out = [];
  for (const type of ['in-person', 'online']) {
    for (let page = 1; page <= pages; page++) {
      const d = await http.json(`https://devpost.com/api/hackathons?challenge_type[]=${type}&status[]=upcoming&status[]=open&order_by=recently-added&page=${page}`);
      for (const h of d.hackathons || []) {
        const dates = (h.submission_period_dates || '').match(/^(\w{3}) (\d+)(?:, (\d{4}))? - (?:(\w{3}) )?(\d+), (\d{4})$/);
        const end = dates ? Date.parse(`${dates[4] || dates[1]} ${dates[5]}, ${dates[6]} 23:59 PST`) : null;
        const start = dates ? Date.parse(`${dates[1]} ${dates[2]}, ${dates[3] || dates[6]} 09:00 PST`) : null;
        const loc = h.displayed_location?.location || '';
        if (h.invite_only) continue;
        out.push({ title: h.title, kind: 'hackathon', org: h.organization_name || '', url: cleanUrl(h.url), start, end, city: type === 'online' ? '' : loc, country: '', mode: type === 'online' ? 'online' : 'in person', deadline: type === 'online' ? end : null, prize: Number(String(h.prize_amount || '').replace(/<[^>]+>/g, '').replace(/[^\d]/g, '')) * (/\$/.test(h.prize_amount || '') ? 1 : 0), note: '', src: 'devpost', hosts: [h.organization_name] });
      }
      if (!d.hackathons?.length || page * (d.meta?.per_page || 9) >= (d.meta?.total_count || 0)) break;
    }
  }
  return out.filter((o) => (o.mode === 'online' ? o.prize >= 10_000 : isNear(o.city, cfg.near)));
}

// ---------- Cerebral Valley: the list is oldest first, so read it from the end ----------
export async function cerebralValley(cfg) {
  const api = 'https://api.cerebralvalley.ai/v1/public/event/pull?approved=true';
  const total = (await http.json(api)).totalCount;
  const out = [];
  for (let off = Math.max(0, total - 20), n = 0; n < 60; off -= 20, n++) {
    const { events = [] } = await http.json(`${api}&offset=${Math.max(0, off)}`);
    for (const e of events) {
      const start = ms((e.startDateTime || '').replace(' ', 'T') + 'Z');
      if (!start || start < Date.now() || !(e.type === 'HACKATHON' || isHack(e.name))) continue;
      const text = e.description || '';
      out.push({ title: e.name, kind: 'hackathon', org: e.CVEvent ? 'Cerebral Valley' : '', url: cleanUrl(e.url), start, end: ms((e.endDateTime || '').replace(' ', 'T') + 'Z'), city: e.location || '', country: '', mode: /remote|online|virtual/i.test(e.location || '') ? 'online' : 'in person', deadline: deadlineOf(text), prize: prizeOf(text), note: '', src: 'cerebralvalley', hosts: [e.CVEvent ? 'Cerebral Valley' : ''], hs: highSchoolOnly(e.name + '\n' + text) });
    }
    if (off <= 0 || (events[0] && ms((events[0].startDateTime || '').replace(' ', 'T') + 'Z') < Date.now())) break;
  }
  return out.filter((o) => o.url && (o.mode === 'online' || isNear(o.city, cfg.near)));
}

// ---------- flagship pages: notice the moment one opens ----------
const MIN = 60_000;
const every = (w, old) => (old?.err ? Math.min(2 ** old.err, 12) * 60 : old?.render ? { S: 30, A: 60, B: 180 }[w.t] : { S: 20, A: 20, B: 60 }[w.t]) * MIN;

async function readPage(w, old) {
  if (!old?.render) {
    const text = await http.text(w.u, { retries: 1, timeout: 20_000 }).then(textOf).catch((e) => { if (/HTTP 404/.test(e.message)) throw e; return ''; });
    if (text.length > 400) return { text, render: false };
  }
  const text = await renderText(w.u);
  if (/security verification|verify(ing)? you are (not a bot|human)|enable javascript and cookies|just a moment|checking your browser/i.test(text) && text.length < 900) throw new Error('refuses robots'); // then we leave it alone: the scout covers it
  return { text, render: true };
}

const PAGE_RULES = 2; // raise it when pages are read differently: the first read after that is a baseline, not news

/** Reads the pages that are due. `opened`: those that say "apply" now and did not before. `changed`: other news on them. */
export async function watchPages(cfg, state, { now = Date.now(), read = readPage } = {}) {
  const opened = [], changed = [], errors = [];
  for (const w of cfg.watch) if (state[w.n]?.u && state[w.n].u !== w.u) delete state[w.n]; // another address: start over, nothing to compare with
  const current = (o) => o?.v === PAGE_RULES || o?.tried === PAGE_RULES;
  const due = cfg.watch.filter((w) => !w.nofetch && (!current(state[w.n]) || now - state[w.n].at >= every(w, state[w.n]) - 2 * MIN));
  await http.mapLimit(due, 4, async (w) => {
    const old = state[w.n];
    try {
      let { text, render } = await read(w, old);
      let st = pageState(text);
      const known = old?.st && old.render === render && old.v === PAGE_RULES, turned = known && st === 'open' && old.st !== 'open' && !(old.openAt > now - 21 * DAY);
      if (turned) { ({ text } = await read(w, old)); st = pageState(text); } // read twice: half a page is not news
      // only the sentences that matter, without running clocks, so a new sponsor logo is not a change
      const lines = text.split(/(?<=[.!?])\s+|\s{2,}/).filter((s) => /appl(y|ication)|deadline|regist|open|close|20\d\d|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d/i.test(s)).map((s) => s.slice(0, 240).replace(/\b\d+\s*(d|h|m|s|days?|hours?|hrs?|min(ute)?s?|sec(ond)?s?)\b|\bY: \d+/gi, '').trim());
      const sig = [...new Set(lines)].sort().join('\n').slice(0, 4000);
      const flipped = turned && old.sig !== sig; // the same sentences, read differently by a newer version of this file, are not news
      const news = { name: w.n, url: w.apply || w.u, page: w.u, tier: w.t, text: lines.slice(0, 12).join(' ').slice(0, 900), at: now };
      if (flipped && st === 'open') opened.push({ ...news, deadline: deadlineOf(text, now), start: startOf(text, now) });
      else if (known && old.sig !== sig) changed.push(news);
      state[w.n] = { v: PAGE_RULES, u: w.u, sig, at: now, st, render, openAt: st === 'open' ? now : old?.openAt || 0, dl: deadlineOf(text, now), start: startOf(text, now), ok: now, since: flipped && st === 'open' ? now : st === 'open' ? old?.since || 0 : 0 };
    } catch (e) { state[w.n] = { ...old, u: w.u, tried: PAGE_RULES, at: now, err: (old?.err || 0) + 1 }; errors.push(`${w.n}: ${e.message.slice(0, 90)}`); }
  });
  return { opened, changed, errors, read: due.length };
}

export { normName };
