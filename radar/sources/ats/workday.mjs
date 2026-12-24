// Workday (myworkdayjobs.com and myworkdaysite.com).
// Every career site publishes a sitemap for programs (its robots.txt names it): one request, and every open posting is a
// link that carries its title, place and requisition number. So a look costs one request. The search, which knows the
// exact titles and dates, is asked only when the sitemap shows something new, and now and then on every site:
//   - most sitemaps hold the whole site, but some stop at the newest 100 postings, and an older internship is missing there
//   - about one title in sixty was changed after its link was made, and no longer says intern in the link

import { READER as UA } from '../../lib/http.mjs'; // no browser: it says what it is, asks slowly, and stops when it is turned away

const u = (s) => { try { return new URL(s); } catch { return null; } };
const LOCALE = /^[a-z]{2}-[a-z]{2}$/i;

function parse(url) {
  const x = u(url);
  if (!x) return null;
  const seg = x.pathname.split('/').filter(Boolean);
  let m = x.hostname.match(/^([^.]+)\.(wd\d+)\.myworkdayjobs\.com$/i);
  if (m) {
    const i = LOCALE.test(seg[0] || '') ? 1 : 0;
    const site = seg[i];
    if (!site || site === 'wday') return null;
    return { host: x.hostname.toLowerCase(), tenant: m[1].toLowerCase(), site, rest: seg.slice(i + 1), style: 'jobs' };
  }
  m = x.hostname.match(/^(wd\d+)\.myworkdaysite\.com$/i);
  if (m) {
    const i = seg.indexOf('recruiting');
    if (i < 0 || !seg[i + 1] || !seg[i + 2]) return null;
    return { host: x.hostname.toLowerCase(), tenant: seg[i + 1].toLowerCase(), site: seg[i + 2], rest: seg.slice(i + 3), style: 'site' };
  }
  return null;
}

function jobKey(rest) {
  // rest: ['job', '<location>', '<Title-Slug_REQID>', 'apply', ...]
  const j = rest.indexOf('job');
  if (j < 0) return null;
  const slug = rest.slice(j + 1).filter((s) => !/^apply$|^autofillWithResume$|^useMyLastApplication$/i.test(s)).pop();
  if (!slug) return null;
  const req = slug.includes('_') ? slug.slice(slug.lastIndexOf('_') + 1) : slug;
  return decodeURIComponent(req).toLowerCase();
}

/** The title as the link tells it: "job/Austin-TX/XMLNAME-2027-Software-Intern--AI-ML-_R123-1" -> "2027 Software Intern AI ML". */
export function titleFrom(link) {
  const slug = decodeURIComponent((u(link)?.pathname || '').split('/').filter((s) => s && !/^apply$/i.test(s)).pop() || '');
  const t = slug.includes('_') ? slug.slice(0, slug.lastIndexOf('_')) : slug;
  return t.replace(/^XMLNAME-/, '').replace(/-{3,}/g, ' - ').replace(/(?<! )[-_]+(?! )/g, ' ').replace(/\bco op\b/gi, 'Co-op').replace(/ (R\d*|REQ|JR)$/, '').trim();
}
/** Its place: "job/Santa-Clara-CA/..." -> "Santa Clara, CA". Some links have none. */
export function placeFrom(link) {
  const seg = (u(link)?.pathname || '').split('/').filter(Boolean), j = seg.indexOf('job');
  if (j < 0 || seg.length < j + 3) return '';
  return decodeURIComponent(seg[j + 1]).replace(/^XMLNAME-/, '').replace(/-{3,}/g, ' - ').replace(/-+/g, ' ').trim().replace(/ ([A-Z]{2})$/, ', $1');
}
export const linksIn = (xml) => [...new Set([...String(xml).matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&')))].filter((x) => x.includes('/job/'));

const CAP = 100; // a sitemap with exactly this many postings may have stopped there; one with more, or fewer, holds them all
const HOUR = 3_600_000;
const SEARCH_CUT = 40 * HOUR; // how often the search is asked anyway: well inside the three days a posting stays open unseen
const SEARCH_WHOLE = 120 * HOUR; // where the sitemap holds everything, only for titles that were changed
/** A board's own place in that time, so that seventeen hundred boards are not all searched on the same day. */
const phase = (key) => { let h = 0; for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0; return (h % 997) / 997; };

function postedAtFrom(postedOn, now = Date.now()) {
  // Workday only says "Posted Today / Yesterday / N Days Ago": keep day precision (UTC midnight),
  // which the UI renders as a date rather than a fake "10m ago".
  const s = String(postedOn || '').toLowerCase();
  const day = 86_400_000;
  const midnight = (t) => new Date(Math.floor(t / day) * day).toISOString();
  if (s.includes('today')) return midnight(now);
  if (s.includes('yesterday')) return midnight(now - day);
  const m = s.match(/(\d+)\+?\s*days?/);
  if (m && !s.includes('+')) return midnight(now - Number(m[1]) * day);
  return null;
}

export default {
  id: 'wd',
  label: 'Workday',
  kind: 'platform',
  direct: true,
  // Seconds between looks. 1,675 boards on 14 clusters, each cluster one address to Cloudflare: at every 5 minutes that
  // was four requests a second, and in December the big clusters began to turn the radar away.
  pace: { S: 900, A: 3600, hot: 10_800, cold: 43_200 },

  instanceFromUrl(url, company) {
    const p = parse(url);
    if (!p) return null;
    return { key: `wd:${p.tenant}:${p.site.toLowerCase()}`, host: p.host, tenant: p.tenant, site: p.site, style: p.style, company };
  },

  canon(url) {
    const p = parse(url);
    if (!p) return null;
    const k = jobKey(p.rest);
    return k ? `wd:${p.tenant}:${k}` : null;
  },

  async poll(inst, ctx) {
    const base = inst.style === 'site' ? `https://${inst.host}/recruiting/${inst.tenant}/${inst.site}` : `https://${inst.host}/${inst.site}`;
    const api = `https://${inst.host}/wday/cxs/${inst.tenant}/${inst.site}`;
    const items = new Map();
    const known = (sid) => ctx.known?.(sid, 'wd');

    const search = async (searchText, maxPages) => {
      for (let page = 0; page < maxPages; page++) {
        const r = await ctx.http.json(`${api}/jobs`, { method: 'POST', ua: UA, headers: { accept: 'application/json' }, body: { appliedFacets: {}, limit: 20, offset: page * 20, searchText } });
        const posts = r.jobPostings || [];
        let hits = 0;
        for (const p of posts) {
          if (!p.title || !p.externalPath || !ctx.isInternTitle(p.title)) continue;
          hits++;
          const url = base + p.externalPath, sid = this.canon(url);
          if (!sid || items.has(sid)) continue;
          items.set(sid, {
            sid, title: p.title.trim(), url, company: inst.company, postedAt: postedAtFrom(p.postedOn),
            locations: !p.locationsText ? [] : /^\d+ locations$/i.test(p.locationsText) ? ['Multiple locations'] : [p.locationsText],
          });
        }
        if (posts.length < 20 || hits < posts.length * 0.3) break;
      }
    };

    let links = [];
    try { links = linksIn(await ctx.http.text(`${base}/siteMap.xml`, { ua: UA, headers: { accept: 'application/xml' } })); } catch (e) {
      if (typeof e.status !== 'number' || e.status === 429) throw e; // no answer, or not now; anything else: a site without a sitemap
    }
    const whole = links.length > 0 && links.length !== CAP;
    const open = new Map(links.map((x) => [this.canon(x), x]));
    open.delete(null);
    const looked = (inst.looked ??= new Set()); // looked up before and not kept: their exact title said no
    const fresh = new Set([...open].filter(([sid, x]) => !looked.has(sid) && !known(sid) && ctx.isInternTitle(titleFrom(x)) && (ctx.wants?.(titleFrom(x), inst.company) ?? true)).map(([sid]) => sid));

    const now = Date.now(), every = whole ? SEARCH_WHOLE : SEARCH_CUT;
    let mark = inst.mark || (whole ? now - every * phase(inst.key || '') : 0);
    const due = !links.length || now - mark >= every;
    if (due || fresh.size) try {
      await search('intern', 6);
      if (due || [...fresh].some((sid) => /co-?op/i.test(titleFrom(open.get(sid))))) await search('co-op', 1);
      if (due) mark = now;
    } catch (e) { if (!links.length) throw e; } // the sitemap's word is enough for now

    // What the search did not show: a known posting is still open, and a new one is read from its own page.
    let pages = 0;
    for (const [sid, x] of open) {
      if (items.has(sid)) continue;
      const j = known(sid);
      if (j) { items.set(sid, { sid, title: j.t, company: inst.company }); continue; }
      if (!fresh.has(sid)) continue;
      const it = { sid, title: titleFrom(x), url: x, company: inst.company, locations: [placeFrom(x)].filter(Boolean) };
      if (pages++ < 5) try {
        const d = (await ctx.http.json(api + x.slice(x.indexOf('/job/')), { ua: UA, retries: 0 })).jobPostingInfo;
        if (d?.title) Object.assign(it, { title: d.title.trim(), locations: [d.location, ...(d.additionalLocations || [])].filter(Boolean), postedAt: /^\d{4}-\d\d-\d\d$/.test(d.startDate || '') ? `${d.startDate}T00:00:00Z` : null });
      } catch { /* the link has said enough */ }
      items.set(sid, it);
    }
    for (const sid of fresh) looked.add(sid);
    return { complete: whole, items: [...items.values()], mark };
  },
};
