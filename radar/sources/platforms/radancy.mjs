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
  'careers.arm.com': 'Arm',
  'jobs.citi.com': 'Citi',
  'careers.leidos.com': 'Leidos',
  'careers.astrazeneca.com': 'AstraZeneca',
  'www.schwabjobs.com': 'Charles Schwab',
  'jobs.mayoclinic.org': 'Mayo Clinic',
  'jobs.comcast.com': 'Comcast',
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

/** The list, entry by entry. The title is the link's heading (or the link itself); place and date stand in the link or right after it. */
export function rows(html, http) {
  const parts = String(html).split(/(?=<a\b[^>]*\bhref="[^"]*\/job\/[^"]+")/).slice(1);
  return parts.map((part) => {
    const href = part.match(/\bhref="([^"]*\/job\/[^"]+)"/)[1], end = part.indexOf('</a>'), link = part.slice(part.indexOf('>') + 1, end < 0 ? undefined : end);
    const inner = (re, from) => http.htmlText((from.match(re) || [])[1] || '');
    const title = inner(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/, link) || inner(/<\w+[^>]*class="[^"]*job-title[^"]*"[^>]*>([\s\S]*?)<\/\w+>/i, link) || http.htmlText(link);
    const place = inner(/<(?:span|p|div|li)[^>]*class="[^"]*location[^"]*"[^>]*>([\s\S]*?)<\/(?:span|p|div|li)>/i, part);
    const day = part.match(/date-posted[^>]*>\s*(\d\d)\/(\d\d)\/(20\d\d)/);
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
    let total = Infinity, pages = Infinity, seen = 0, read = 0;
    for (let page = 1; page <= Math.min(MAX_PAGES, pages) && seen < total; page++) {
      const d = await ctx.http.json(`${origin}/search-jobs/results?${query(page)}`, { headers: { 'x-requested-with': 'XMLHttpRequest' }, timeout: 40_000 });
      if (typeof d?.results !== 'string') throw new Error(`radancy ${instance.host}: no result list`);
      const n = Number((d.results.match(/data-total-results="(\d+)"/) || [])[1]), list = rows(d.results, ctx.http);
      if (!Number.isFinite(n)) throw new Error(`radancy ${instance.host}: no result count`);
      total = n; seen += list.length;
      pages = Number((d.results.match(/data-total-pages="(\d+)"/) || [])[1]) || Infinity;
      for (const r of list) {
        const url = new URL(r.href, origin).href, sid = this.canon(url);
        if (!sid || items.has(sid) || !ctx.isInternTitle(r.title)) continue;
        items.set(sid, { sid, title: r.title, url, locations: r.place ? [r.place] : [], postedAt: r.postedAt, comp: null });
      }
      if (!list.length) break;
      read = page;
    }
    // some sites count more postings than they list, so reading every page they name is the whole list too
    return { complete: seen >= total || read >= pages, items: [...items.values()] };
  },
};
