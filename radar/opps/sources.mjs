// More sources, all public, none of them needing Claude, a browser or a login:
//   aiSafety    fellowships, residencies and bootcamps in AI safety, with dates (aisafety.com keeps the list)
//   workshops   paper deadlines of workshops at the big AI conferences (OpenReview)
//   calendars   what labs and builder groups put on their own event calendars (Luma), the moment it is up
//   sprints     Apart Research's weekend research sprints
//   hiring      startups that ask for interns in Hacker News' monthly "Who is hiring?"
//   postings    single job-board postings on the watchlist: open for as long as the board serves them
//   conferences research conferences held in California (ccfddl keeps the list): where people from the labs are in one room
//   contests    machine learning contests on every platform (mlcontests.com keeps the list), with the last day to enter
//   ucsb        talks and summits about AI, robots, brains and startups on his own campus
// Same shape as collect.mjs, plus `say`: a sentence of detail for the web page.

import * as http from '../lib/http.mjs';
import { cleanUrl, deadlineOf, endOfDay, highSchoolOnly, hostTier, isHack, isNear, isProgram, DAY } from './lib.mjs';
import { lumaItem } from './collect.mjs';
import { textOf } from './render.mjs';

const ms = (s) => { const t = s ? Date.parse(s) : NaN; return Number.isFinite(t) ? t : null; };
const wait = (n) => new Promise((r) => setTimeout(r, n));
const first = (s = '', max = 170) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length <= max ? t : t.slice(0, max + 1).replace(/\s+\S*$/, '').replace(/[,;:]$/, '') + '…'; };

// ---------- aisafety.com ----------
/** The page ships its records as JSON inside script text. Finds every object that starts like a record. */
export function records(html) {
  let t = '';
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g)) t += JSON.parse(`"${m[1]}"`);
  const out = new Map();
  for (const m of t.matchAll(/\{"id":"rec\w+","name":/g)) {
    let depth = 0, quoted = false;
    for (let j = m.index; j < t.length; j++) {
      const c = t[j];
      if (quoted) { if (c === '\\') j++; else if (c === '"') quoted = false; continue; }
      if (c === '"') quoted = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) { try { const o = JSON.parse(t.slice(m.index, j + 1)); out.set(o.id, o); } catch { /* not a record */ } break; }
    }
  }
  return [...out.values()];
}

export function fromAiSafety(list, cfg, now = Date.now()) {
  const out = [];
  for (const o of list) {
    if (o.applicationStatus !== 'Open' || o.notYetOpen) continue;
    const type = (o.type || [])[0] || '', focus = o.focus || [], where = o.location || '';
    if (type === 'Course' || !focus.some((f) => f === 'Technical' || f === 'General')) continue;
    if (highSchoolOnly(`${o.name}\n${o.description}`) || /non-trivial|\bESPR\b|career pivot|mid-career|AI Security Bootcamp/i.test(o.name)) continue;
    const near = isNear(where, cfg.near), remote = /online/i.test(o.mode || where) || !where;
    const paid = o.stipend === 'Stipend included', hard = o.entryBar === 'High';
    if (!near && !remote && !(paid && (hard || o.entryBar === 'Mid'))) continue; // abroad only when it is selective and paid
    const city = where.split('&').map((s) => s.trim()).filter((s) => !/online/i.test(s));
    const title = o.name.replace(/\s*\((weekday|weekend)\)/i, '').trim();
    out.push({
      title, kind: type === 'Fellowship' ? (/residen/i.test(title) ? 'residency' : 'fellowship') : 'program', org: '', url: cleanUrl(o.url),
      start: ms(o.startDate), end: ms(o.endDate), city: city.find((c) => isNear(c, cfg.near)) || city[0] || '', country: '', mode: remote && !near ? 'online' : 'in person',
      deadline: o.applicationsClose ? endOfDay(o.applicationsClose) : null, rolling: !o.applicationsClose,
      opened: ms(o.dateAdded), prize: 0, src: 'aisafety', hosts: [], tier: hard && paid ? 'A' : 'B',
      note: [o.timeCommitment, paid ? 'paid' : /covered/i.test(o.stipend || '') ? 'costs covered' : 'unpaid', o.lengthBucket?.toLowerCase()].filter(Boolean).join(', '), say: first(o.description),
    });
  }
  return out.filter((o) => o.url && !(o.start && !o.deadline && o.start < now));
}
export async function aiSafety(cfg) {
  const list = records(await http.text('https://aisafety.com/training', { timeout: 30_000 }));
  if (list.length < 40) throw new Error(`aisafety.com: only ${list.length} records, layout changed?`);
  return fromAiSafety(list, cfg);
}

// ---------- OpenReview: workshops with a paper deadline ----------
const OR = 'https://api2.openreview.net';
/** One at a time with a pause: OpenReview answers "rate limit" to anything faster. Looked up again only when old. */
export async function workshops(cfg, { cache, now = Date.now(), get = (u) => http.json(u, { retries: 1, timeout: 20_000 }), page = (u) => http.text(u, { retries: 1, timeout: 15_000 }).then(textOf), pause = 1100 }) {
  const conf = new RegExp(`^(${cfg.workshops.venues.join('|')})[^/]*/(20\\d\\d)/Workshop/[^/]+$`, 'i'), year = new Date(now).getUTCFullYear();
  const all = (await get(`${OR}/groups?id=active_venues`)).groups?.[0]?.members;
  if (!Array.isArray(all)) throw new Error('OpenReview venue list changed');
  const late = now > Date.UTC(year, 10, 1); // by November this year's conferences no longer take papers
  const ids = all.filter((id) => { const m = id.match(conf); return m && Number(m[2]) >= year + (late ? 1 : 0) && !/_(tutorial|challenge|competition|demo)/i.test(id); });
  let looks = 0;
  const look = async (u) => { if (looks++ >= 60) throw new Error('enough for one run'); await wait(pause); return get(u).catch((e) => { if (/HTTP 404/.test(e.message)) return null; throw e; }); };
  for (const id of ids) {
    const old = cache[id] || {};
    try {
      if (!old.title || now - old.at > 14 * DAY) {
        const c = (await look(`${OR}/groups?id=${encodeURIComponent(id)}`))?.groups?.[0]?.content || {};
        Object.assign(old, { title: c.title?.value || '', site: (c.website?.value || '').replace(/^(?!https?:)(?=.)/, 'https://'), where: c.location?.value || '', start: Number(c.start_date?.value) || ms(c.start_date?.value), at: now });
      }
      if (now - (old.dueAt || 0) > (old.due ? 2 : 1) * DAY) {
        const inv = (await look(`${OR}/invitations?id=${encodeURIComponent(id)}/-/Submission`))?.invitations?.[0];
        old.due = inv?.duedate || (/^https?:/.test(old.site) ? deadlineOf(await page(old.site).catch(() => ''), now) : null) || old.due || null;
        old.up = inv?.tcdate || old.up || null; old.dueAt = now;
      }
      cache[id] = old;
    } catch (e) { cache[id] = old; if (/enough|HTTP 429/.test(e.message)) break; }
  }
  for (const id of Object.keys(cache)) if (!ids.includes(id)) delete cache[id];
  const topic = new RegExp(cfg.workshops.topics, 'i');
  return ids.map((id) => ({ id, ...cache[id] })).filter((w) => w.title && w.due > now && (isNear(w.where, cfg.near) || !w.where) && topic.test(w.title)).map((w) => {
    const y = w.id.match(conf)[2], name = w.id.match(conf)[1].replace(/\..*$/, '');
    const full = w.title.replace(/^(the )?(ICLR|ICML|NeurIPS|CoRL|COLM|RSS)( 20\d\d)? workshop (on|for):? /i, '').replace(/^(the )?(first|second|third|fourth|fifth|sixth|\d+(st|nd|rd|th)) (international )?workshop (on|for) /i, '').replace(/^workshop (on|for) /i, '');
    return { title: `${full.length > 70 ? full.split(/:\s|\s[-–—]\s/)[0] : full} (${name.toUpperCase()} ${y} workshop)`, kind: 'workshop', org: `${name.toUpperCase()} ${y}`, url: cleanUrl(w.site) || `https://openreview.net/group?id=${w.id}`, start: w.start, end: null, city: w.where, country: '', mode: 'in person',
      deadline: w.due, opened: w.up, prize: 0, src: 'openreview', hosts: [], tier: 'A', note: 'Paper deadline', say: first(w.title) };
  });
}

// ---------- calendars on Luma ----------
/** cfg.calendars, and every calendar on which the search has seen a big name host something (cache.seen). */
export async function calendars(cfg, { seen = {}, now = Date.now() }) {
  const list = new Map(cfg.calendars.map((c) => [c.id, c]));
  for (const [id, c] of Object.entries(seen)) if (!list.has(id) && now - c.at < 120 * DAY) list.set(id, { id, n: c.n, t: c.t });
  const res = await http.mapLimit([...list.values()], 3, (c) => http.json(`https://api.lu.ma/calendar/get-items?calendar_api_id=${c.id}&pagination_limit=50&period=future`, { retries: 1 }));
  const bad = res.filter((r) => !r.ok);
  if (bad.length > res.length / 2) throw new Error(`Luma calendars failing: ${bad[0].error.message}`);
  const out = [];
  res.forEach((r, i) => {
    const c = [...list.values()][i];
    for (const e of (r.ok && r.value.entries) || []) {
      const v = e.event; if (!v || v.visibility !== 'public') continue;
      const o = lumaItem({ ...e, calendar: { name: c.n } }), big = isHack(v.name) || isProgram(v.name), tier = c.t === 'S' ? 'S' : hostTier([v.name], cfg.hosts)?.tier || c.t;
      const near = isNear(o.city, cfg.near);
      if (!big && !(near && (tier === 'S' || (tier === 'A' && c.all)) && o.start < now + 60 * DAY)) continue; // ordinary evenings only near home, and from names that matter
      if (big && !near && o.mode !== 'online') continue;
      out.push({ ...o, kind: big ? o.kind : 'event', tier, src: 'lumacal', org: c.n });
    }
  });
  return out;
}

// ---------- Apart Research ----------
export function fromApart(html, now = Date.now()) {
  const out = [];
  for (const m of html.matchAll(/<article[\s\S]*?<\/article>/g)) {
    const href = m[0].match(/href="(\/sprints\/[\w-]+)"/)?.[1], text = textOf(m[0]).replace(/\s+/g, ' ');
    const d = text.match(/\b([A-Z][a-z]{2}) (\d{1,2}) ?[-–] ?(?:([A-Z][a-z]{2}) )?(\d{1,2}), (20\d\d)/);
    if (!href || !d) continue;
    const start = Date.parse(`${d[1]} ${d[2]}, ${d[5]} 09:00 PST`), title = textOf(m[0].match(/<h[1-4][\s\S]*?<\/h[1-4]>/)?.[0] || '').replace(/\s+/g, ' ').trim();
    if (!title || !(start > now)) continue;
    out.push({ title, kind: 'hackathon', org: 'Apart Research', url: `https://apartresearch.com${href}`, start, end: Date.parse(`${d[3] || d[1]} ${d[4]}, ${d[5]} 23:59 PST`), city: '', country: '', mode: 'online', deadline: start, opened: null, prize: 0, src: 'apart', hosts: ['Apart Research'], tier: 'A', note: 'Free research weekend; the best teams go on to a fellowship', say: first(text.slice(text.indexOf(title) + title.length).replace(/Read more.*$/, '')) });
  }
  return [...new Map(out.map((o) => [o.url, o])).values()];
}
export const sprints = async () => fromApart(await http.text('https://apartresearch.com/sprints', { timeout: 20_000 }));

// ---------- Hacker News: Who is hiring? ----------
const strip = (h = '') => http.htmlText(h.replace(/<p>/g, '\n'));
/** A startup's own words with a person's address in them. The newest thread only, near home or remote, AI or software. */
export function fromHiring(comments, cfg, now = Date.now()) {
  const out = [];
  for (const c of comments) {
    const text = strip(c.comment_text), head = text.split('\n')[0].trim();
    if (!/\binterns?(hips?)?\b/i.test(text) || /no interns|not (hiring|accepting|looking for) interns|interns?: no/i.test(text) || !/\|/.test(head)) continue;
    if (!/\b(AI|ML|LLM|agent|robot|machine learning|software|full.?stack|backend|infra)/i.test(text)) continue;
    const near = cfg.near.find((n) => new RegExp(`\\b${n}\\b`, 'i').test(head)) || (/\bSF\b/.test(head) ? 'San Francisco' : ''), us = near || /\b(NYC|New York|Seattle|USA?|remote)\b/i.test(head);
    if (!us) continue;
    const co = head.split('|')[0].replace(/\(.*?\)|https?:\S+/g, '').trim().slice(0, 40);
    const about = text.split(/(?<=[.!?\n])\s+/).find((s) => /\binterns?(hips?)?\b/i.test(s)) || head;
    if (co.length > 1) out.push({ title: `${co}: intern, from its own post on Hacker News`, kind: 'internship', org: co, url: `https://news.ycombinator.com/item?id=${c.objectID}`, start: null, end: null, city: near || (/remote/i.test(head) ? 'Remote' : ''), country: 'US', mode: '', deadline: null, opened: ms(c.created_at) || now, prize: 0, src: 'hn', hosts: [], note: 'Write to the founder directly', say: first(about) });
  }
  return out;
}
export async function hiring(cfg, now = Date.now()) {
  const A = 'https://hn.algolia.com/api/v1';
  const thread = (await http.json(`${A}/search_by_date?tags=story,author_whoishiring&query=${encodeURIComponent('Who is hiring?')}&hitsPerPage=5`)).hits.find((h) => /Who is hiring/i.test(h.title));
  if (!thread || now - Date.parse(thread.created_at) > 45 * DAY) return [];
  const d = await http.json(`${A}/search_by_date?tags=comment,story_${thread.objectID}&query=intern&hitsPerPage=200`);
  return fromHiring(d.hits.filter((h) => String(h.parent_id) === String(thread.objectID)), cfg, now);
}

// ---------- conferences near home ----------
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** "April 26-28, 2027", "June 30 - July 2, 2027", "FEBRUARY 23-25, 2027": the first day, in the morning in California. */
export const firstDay = (s, year) => {
  const m = (s || '').match(/\b([a-z]{3})[a-z]*\.? (\d{1,2})\b/i), mo = m ? MON.indexOf(m[1].toLowerCase()) : -1;
  return mo < 0 ? null : Date.UTC(year, mo, Number(m[2]), 17);
};
const FIELDS = { AI: 'A', DB: 'B', CG: 'B', HI: 'B', SC: 'B', MX: 'B' }; // the list's own fields: AI, data, graphics, people, security, mixed
export function fromConferences(yml, cfg, now = Date.now()) {
  const out = [];
  for (const c of yml.split(/^- title: /m).slice(1)) {
    const name = c.split('\n', 1)[0].trim(), get = (k, t = c) => (t.match(new RegExp(`^\\s+${k}: *['"]?(.*?)['"]?\\s*$`, 'm')) || [])[1] || '';
    const field = get('sub');
    if (!FIELDS[field]) continue;
    for (const y of c.split(/^\s+- year: /m).slice(1)) {
      const year = Number(y.slice(0, 4)), place = get('place', y), start = firstDay(get('date', y), year), url = cleanUrl(get('link', y));
      if (!url || !start || start < now || start > now + 330 * DAY || !(isNear(place, cfg.near) || /\bCA\b|California/.test(place))) continue;
      out.push({ title: `${name.replace(/^ACM /, '')} ${year}`, kind: 'event', org: name, url, start, end: null, city: place.split(',').map((s) => s.trim()).find((s) => isNear(s, cfg.near)) || place.split(',')[0], country: 'US', mode: 'in person', deadline: null, opened: null, prize: 0, src: 'conf', hosts: [], tier: FIELDS[field] === 'A' || /agent|robot|machine learning/i.test(get('description')) ? 'A' : 'B', note: 'Research conference', say: `${get('description')}, ${get('date', y)}.` });
    }
  }
  return out;
}
export async function conferences(cfg) {
  const yml = await http.text('https://ccfddl.github.io/conference/allconf.yml', { timeout: 40_000 });
  if ((yml.match(/^- title: /gm) || []).length < 150) throw new Error('conference list changed its layout');
  return fromConferences(yml, cfg);
}

// ---------- contests ----------
const PLAY = /agent|\bllm|\bnlp|robot|control|neuro|brain|game|cod(e|ing)|program|reason|embod|vision|optimi|harness|benchmark/i;
const DULL = /medic|health|clinic|cancer|cardi|biolog|chem|trading|equit|crypto|forecast|weather|agricult|tabular/i;
/** What Kaggle and the others run. The day that counts is the last one to enter, which can be a week before the end. */
export function fromContests(list, cfg, now = Date.now()) {
  const day = (s) => { const t = s ? Date.parse(`${s} UTC`) : NaN; return Number.isFinite(t) ? endOfDay(new Date(t).toISOString()) : null; };
  return list.map((c) => {
    const prize = /\$/.test(c.prize || '') ? Number(c.prize.replace(/[^\d]/g, '')) : 0, by = c.sponsor && c.sponsor !== c.platform ? c.sponsor.trim() : '';
    return { title: by && !c.name.includes(by) ? `${by}: ${c.name}` : c.name, kind: 'competition', org: by || c.platform || '', url: cleanUrl(c.url), start: null, end: day(c.deadline), city: '', country: '', mode: 'online', deadline: day(c['registration-deadline']) || day(c.deadline), opened: day(c.launched) && Math.min(now, day(c.launched)), rolling: false, prize, src: 'contests', hosts: [by], tier: prize >= 100_000 ? 'A' : 'B', note: '', say: first(c.note || ''), topic: `${c.name} ${(c.tags || []).join(' ')}` };
  }).filter((o) => o.url && o.deadline > now && o.prize >= 10_000 && PLAY.test(o.topic) && !DULL.test(o.topic)).map(({ topic, ...o }) => o);
}
export async function contests(cfg) {
  const list = (await http.json('https://raw.githubusercontent.com/mlcontests/mlcontests.github.io/master/competitions.json', { timeout: 20_000 })).data;
  if (!Array.isArray(list) || list.length < 100) throw new Error('contest list changed its layout');
  return fromContests(list, cfg);
}

// ---------- his own campus ----------
const TOPIC = /\bAI\b|artificial intelligence|machine learning|language model|robot|neuro|hackathon|start-?up|entrepreneur|venture|data science/i;
const STAFF = /teach|instruct|classroom|pedagog|supervis|certificate|workplace|community of practice|asynchronous|assess|gradescope|faculty|staff|course design/i;
const onCampus = (o) => ({ kind: 'event', org: 'UC Santa Barbara', end: null, city: 'Santa Barbara', country: 'US', mode: 'in person', deadline: null, opened: null, prize: 0, src: 'ucsb', hosts: [], tier: 'B', note: 'On campus', ...o });
/** The institute for mind and machine lists its summits and talks by hand. */
export const fromMind = (html, now = Date.now()) => [...html.matchAll(/<h3>\s*<a href="(\/events\/[^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]{0,900}?<time datetime="([^"]+)"/g)]
  .map((m) => onCampus({ title: textOf(m[2]).trim(), url: `https://mind-machine.ucsb.edu${m[1]}`, start: ms(m[3]) })).filter((o) => o.title && o.start > now);
/** The campus calendar: hundreds of entries, most of them for staff. */
export const fromCampus = (events, now = Date.now()) => events.map((e) => e.event).filter((e) => e && TOPIC.test(e.title) && !STAFF.test(e.title) && e.status !== 'canceled')
  .map((e) => onCampus({ title: e.title.trim(), url: cleanUrl(e.localist_url), start: ms(e.event_instances?.[0]?.event_instance?.start || e.first_date), say: first(e.description_text) })).filter((o) => o.url && o.start > now);
export async function ucsb() {
  const events = [], api = (p) => http.json(`https://www.campuscalendar.ucsb.edu/api/2/events?days=90&pp=100&page=${p}`, { retries: 1, timeout: 20_000 });
  const mind = await http.text('https://mind-machine.ucsb.edu/events', { timeout: 20_000 }).then((h) => fromMind(h), () => []);
  for (let p = 1, last = 1; p <= Math.min(last, 8); p++) { const d = await api(p); events.push(...(d.events || [])); last = d.page?.total || 1; }
  return [...mind, ...fromCampus(events)];
}

// ---------- single postings on the watchlist ----------
/** post: "gh:<board>:<id>" or "ashby:<org>:<id>". Returns 'open' | 'gone' | '' (could not tell) by watch name. */
export async function postings(cfg) {
  const out = {};
  await http.mapLimit(cfg.watch.filter((w) => w.post), 3, async (w) => {
    const [ats, board, id] = w.post.split(':');
    try {
      if (ats === 'gh') { await http.json(`https://boards-api.greenhouse.io/v1/boards/${board}/jobs/${id}`, { retries: 1 }); out[w.n] = 'open'; }
      else {
        const r = await http.json('https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting', { retries: 1, method: 'POST', body: { operationName: 'ApiJobPosting', variables: { organizationHostedJobsPageName: board, jobPostingId: id }, query: 'query ApiJobPosting($organizationHostedJobsPageName: String!, $jobPostingId: String!) { jobPosting(organizationHostedJobsPageName: $organizationHostedJobsPageName, jobPostingId: $jobPostingId) { id title } }' } });
        out[w.n] = r.data?.jobPosting ? 'open' : 'gone';
      }
    } catch (e) { out[w.n] = /HTTP 404/.test(e.message) ? 'gone' : ''; }
  });
  return out;
}
