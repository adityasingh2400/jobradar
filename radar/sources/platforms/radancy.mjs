// Radancy (TalentBrew) career sites: a company's own site in front of its applicant system.
//
// Job URLs:  https://<host>/[<lang>/]job/<city>/<title-slug>/<site>/<id>
// List:      GET https://<host>/search-jobs/results?...&Keywords=intern -> { results: "<html>" } with
//            data-total-results and one <a href="…/job/…"><h2>title</h2> <span>city</span> <span>date</span></a> each.
// The hosts are the companies' own, so the known ones are listed here; a link to one is recognised by its host.
// The keyword search reads descriptions too, so titles are filtered with ctx.isInternTitle.

const SITES = {
  'careers.blackrock.com': 'BlackRock',
  'jobs.paloaltonetworks.com': 'Palo Alto Networks',
  'jobs.boeing.com': 'Boeing',
  'www.capitalonecareers.com': 'Capital One',
};
const PAGE = 100, MAX_PAGES = 6;

function parse(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const host = u.hostname.toLowerCase(), key = SITES[host] ? host : SITES[`www.${host}`] ? `www.${host}` : null;
  if (!key) return null;
  const m = u.pathname.match(/\/job\/.*\/\d+\/(\d{6,})\/?$/);
  return { host: key, id: m ? m[1] : null };
}

const query = (page) => `ActiveFacetID=0&CurrentPage=${page}&RecordsPerPage=${PAGE}&Distance=50&RadiusUnitType=0&Keywords=intern&Location=&ShowRadius=False&IsPagination=False&CustomFacetName=&FacetTerm=&FacetType=0&SearchResultsModuleName=Search+Results&SearchFiltersModuleName=Search+Filters&SortCriteria=0&SortDirection=0&SearchType=1&OrganizationIds=&PostalCode=`;

/** One entry of the list: the title is the heading, the rest of the text is place and date. */
export function rows(html, http) {
  return [...String(html).matchAll(/<a[^>]+href="([^"]*\/job\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map(([, href, body]) => {
    const title = http.htmlText((body.match(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/) || [])[1] || body);
    const place = http.htmlText((body.match(/<(?:span|p|div)[^>]*class="[^"]*location[^"]*"[^>]*>([\s\S]*?)<\/(?:span|p|div)>/i) || [])[1] || '');
    const day = body.match(/\b(\d\d)\/(\d\d)\/(20\d\d)\b/);
    return { href, title, place, postedAt: day ? `${day[3]}-${day[1]}-${day[2]}T00:00:00Z` : null };
  });
}

export default {
  id: 'rad',
  label: 'Radancy',
  kind: 'platform',
  interval: 900,

  instanceFromUrl(url) {
    const p = parse(url);
    return p && { key: `rad:${p.host}`, company: SITES[p.host], host: p.host };
  },

  seedInstances: Object.entries(SITES).map(([host, company]) => ({ key: `rad:${host}`, company, host })),

  canon(url) {
    const p = parse(url);
    return p?.id ? `rad:${p.host}:${p.id}` : null;
  },

  async poll(instance, ctx) {
    const origin = `https://${instance.host}`, items = new Map();
    let total = Infinity, seen = 0;
    for (let page = 1; page <= MAX_PAGES && seen < total; page++) {
      const d = await ctx.http.json(`${origin}/search-jobs/results?${query(page)}`, { headers: { 'x-requested-with': 'XMLHttpRequest' }, timeout: 40_000 });
      if (typeof d?.results !== 'string') throw new Error(`radancy ${instance.host}: no result list`);
      const n = Number((d.results.match(/data-total-results="(\d+)"/) || [])[1]), list = rows(d.results, ctx.http);
      if (!Number.isFinite(n)) throw new Error(`radancy ${instance.host}: no result count`);
      total = n; seen += list.length;
      for (const r of list) {
        const url = new URL(r.href, origin).href, sid = this.canon(url);
        if (!sid || items.has(sid) || !ctx.isInternTitle(r.title)) continue;
        items.set(sid, { sid, title: r.title, url, locations: r.place ? [r.place] : [], postedAt: r.postedAt, comp: null });
      }
      if (!list.length) break;
    }
    return { complete: seen >= total, items: [...items.values()] };
  },
};
