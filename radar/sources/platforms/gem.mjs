// Gem ATS job boards (jobs.gem.com/<org>/<id>).
//
// Job URLs:  https://jobs.gem.com/<org>/<id>[?...]        e.g. https://jobs.gem.com/retool/4003629005
// List:      GET https://api.gem.com/job_board/v0/<org>/job_posts/ -> [{ id, title, absolute_url, location:{name},
//            location_type, employment_type, first_published_at, ... }] — every live posting, one request.
// Ids are only known to be unique inside one org -> sid = gem:<org>:<id>.

function parse(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.hostname.toLowerCase() !== 'jobs.gem.com') return null;
  const [org, id] = u.pathname.split('/').filter(Boolean);
  return org ? { org: org.toLowerCase(), id: id && /^[\w=-]{6,}$/.test(id) ? id : null } : null;
}

export default {
  id: 'gem',
  label: 'Gem',
  kind: 'platform',
  interval: 1500,

  instanceFromUrl(url, company) {
    const p = parse(url);
    return p && { key: `gem:${p.org}`, company: company || p.org, org: p.org };
  },

  seedInstances: [['retool', 'Retool'], ['groq', 'Groq'], ['transluce', 'Transluce']].map(([org, company]) => ({ key: `gem:${org}`, company, org })),

  canon(url) {
    const p = parse(url);
    return p?.id ? `gem:${p.org}:${p.id}` : null;
  },

  async poll(instance, ctx) {
    const org = instance.org || String(instance.key).replace(/^gem:/, '');
    const rows = await ctx.http.json(`https://api.gem.com/job_board/v0/${org}/job_posts/`, { timeout: 40_000 });
    if (!Array.isArray(rows)) throw new Error(`gem: unexpected list for ${org}`);
    const items = [];
    for (const j of rows) {
      const title = String(j.title || '').replace(/\s+/g, ' ').trim(), p = parse(j.absolute_url || '');
      if (!p?.id || !title || !(ctx.isInternTitle(title) || j.employment_type === 'internship')) continue;
      const loc = j.location?.name || '';
      items.push({ sid: `gem:${org}:${p.id}`, title, url: j.absolute_url, locations: loc ? [loc] : [], postedAt: j.first_published_at || null, comp: null, intern: j.employment_type === 'internship' });
    }
    return { complete: true, items };
  },
};
