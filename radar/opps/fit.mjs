// A title does not say who may apply. For the postings that would make the front page, this reads the posting itself, once,
// and looks for the few sentences that rule an undergraduate out or put a price on it:
//   no     only for PhD (or master's) students, or for people who have finished their degree before his
//   price  students need a leave of absence, or it asks for a year away
// Nothing is guessed: when the text is not readable or not clear, the posting stays as it is.

import * as http from '../lib/http.mjs';
import { DAY } from './lib.mjs';
import { textOf } from './render.mjs';

const HTML = (h = '') => http.htmlText(http.htmlText(h)); // Greenhouse sends its HTML escaped, so it needs two passes
const ld = (html) => { // many career sites carry the whole posting as structured data
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) try {
    const d = JSON.parse(m[1]), j = [d, ...(d['@graph'] || []), ...(Array.isArray(d) ? d : [])].find((x) => x?.['@type'] === 'JobPosting');
    if (j?.description) return HTML([j.description, j.qualifications, j.educationRequirements?.credentialCategory].filter((x) => typeof x === 'string').join('\n'));
  } catch { /* not this one */ }
  return '';
};

/** The text of one posting. '' when the site does not give it to a plain request. */
export async function describe(url, board = '') {
  if (/^https:\/\/go\.vansh\.nyc\//.test(url)) { // a public list's short links lead to the employer's page
    const to = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) }).then((r) => r.headers.get('location'), () => '');
    if (to && /^https:/.test(to) && !/vansh\.nyc/.test(to)) return describe(to, board);
    return '';
  }
  const get = (u, o) => http.json(u, { retries: 0, timeout: 15_000, ...o });
  let m;
  if ((m = url.match(/greenhouse\.io\/(?:embed\/)?([\w-]+)\/jobs\/(\d+)/)) || (board && (m = url.match(/gh_jid=(\d+)/)) && (m = [0, board, m[1]]))) return HTML((await get(`https://boards-api.greenhouse.io/v1/boards/${m[1]}/jobs/${m[2]}`)).content);
  if ((m = url.match(/jobs\.ashbyhq\.com\/([^/]+)\/([0-9a-f-]{36})/i))) {
    const r = await get('https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting', { method: 'POST', body: { operationName: 'ApiJobPosting', variables: { organizationHostedJobsPageName: decodeURIComponent(m[1]), jobPostingId: m[2] }, query: 'query ApiJobPosting($organizationHostedJobsPageName: String!, $jobPostingId: String!) { jobPosting(organizationHostedJobsPageName: $organizationHostedJobsPageName, jobPostingId: $jobPostingId) { descriptionHtml } }' } });
    return HTML(r.data?.jobPosting?.descriptionHtml || '');
  }
  if ((m = url.match(/jobs\.lever\.co\/([^/]+)\/([0-9a-f-]{36})/i))) { const j = await get(`https://api.lever.co/v0/postings/${m[1]}/${m[2]}`); return [j.descriptionPlain, ...(j.lists || []).map((l) => `${l.text}\n${HTML(l.content)}`), j.additionalPlain].join('\n'); }
  if ((m = url.match(/^https:\/\/([\w-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([^/]+)\/(job\/.+?)(?:\/apply)?(?:\?|$)/))) return HTML((await get(`https://${m[1]}.${m[2]}.myworkdayjobs.com/wday/cxs/${m[1]}/${m[3]}/${m[4]}`)).jobPostingInfo?.jobDescription || '');
  if ((m = url.match(/apply\.careers\.microsoft\.com\/careers\/job\/(\d+)/))) return HTML((await get(`https://apply.careers.microsoft.com/api/pcsx/position_details?position_id=${m[1]}&domain=microsoft.com&hl=en`)).data?.jobDescription || '');
  if (/linkedin\.com|jobright\.ai|simplify\.jobs|vansh\.nyc/.test(url)) return ''; // someone else's page about the posting
  const html = await http.text(url, { retries: 0, timeout: 15_000 });
  return ld(html) || textOf(html);
}

const UNDER = /\b(bachelor|undergrad\w*|b\.?s\.?\b|b\.?a\.?\b(?! ?ck)|bs\/ms|rising (junior|senior)|junior|sophomore|(3rd|third)[- ]year|college student|associate'?s|no degree|any degree|high school)/i;
// Only what is stated as a condition counts. "Alongside fellow doctoral candidates" is colour, "PhD preferred" is a wish.
const PHD = /\b(enrolled|pursuing|working towards?|studying for|accepted|admitted|completing|registered|current(ly)?|must|required?|requires|minimum)\b[^.\n]{0,90}\b(ph\.?\s?d|doctora(l|te))\b|\b(ph\.?\s?d\.?|doctoral)( students?| candidates?| degree)? (only|required|is required|are required)\b/i;
const WISH = /prefer|a plus|bonus|nice to have|ideal|desired|alongside|equivalent/i;
const GRAD = /\b(enrolled|pursuing)\b[^.\n]{0,60}\b(master'?s|m\.?s\.?|graduate degree|graduate program|advanced degree)\b/i;
const LEAVE = /\bleave of absence\b|\btake a (gap )?(year|semester|term) off\b|\bdrop(ping)? out\b/i;
const MO = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11, spring: 5, summer: 7, fall: 11, winter: 11 };

/** The latest graduation a posting accepts, when it says so ("graduating between December 2026 and June 2027"). ms or 0. */
export function latestGrad(text) {
  let best = 0;
  for (const m of text.matchAll(/\b(graduat\w+|degree completion|completion date)\b[^.\n]{0,40}\b(between|from|by|before|no later than|in|of|is|:)\b[^.\n]{0,90}/gi)) {
    if (/or later|or after|at least|minimum|onwards|\+/i.test(m[0])) return 0; // open-ended
    for (const d of m[0].matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|spring|summer|fall|winter)?[a-z]*\.?,? ?(?:\d{1,2}, )?(20[23]\d)\b/gi)) best = Math.max(best, Date.UTC(Number(d[2]), MO[(d[1] || 'dec').toLowerCase()] ?? 11, 28));
  }
  return best;
}

/** What the text asks for. `grad` is when he finishes ("2028-06"). */
export function judge(text, grad = '2028-06') {
  text = text.replace(/[‘’]/g, "'");
  if (text.length < 300) return { read: 0 };
  const out = { read: 1 }, wants = text.split(/\n+|(?<=[.;])\s+/);
  const phd = wants.find((l) => PHD.test(l) && !UNDER.test(l) && !WISH.test(l)), under = wants.some((l) => UNDER.test(l) && /degree|enrolled|pursuing|student|program|graduat|junior|senior|undergrad/i.test(l));
  if (phd && !under) { out.no = 'PhD students only'; out.line = phd.trim().slice(0, 200); return out; }
  const ms = wants.find((l) => GRAD.test(l) && !UNDER.test(l) && !WISH.test(l) && !/or (a )?(bachelor|undergrad)/i.test(l));
  if (ms && !under) { out.no = 'Graduate students only'; out.line = ms.trim().slice(0, 200); return out; }
  const last = latestGrad(text), his = Date.UTC(Number(grad.slice(0, 4)), Number(grad.slice(5)) - 1, 1);
  if (last && last < his - 20 * DAY) { out.no = `For people who graduate by ${new Date(last).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })}`; return out; }
  const leave = wants.find((l) => LEAVE.test(l) && /student|universit|school|enroll|studies|degree|graduat/i.test(l)); // not the staff benefit
  if (leave) { out.price = 'Students need a leave of absence'; out.line = leave.trim().slice(0, 240); }
  return out;
}

/**
 * Reads the postings near the top that were not read yet, one at a time per site. `cache` is kept by id: what a posting asks
 * for rarely changes, so it is read again after a month. A site that says "too fast" is left alone until the next run.
 */
export async function readFits(list, cache, { grad, max = 24, now = Date.now(), text = describe, pause = 1500 } = {}) {
  const old = (c) => !c || now - c.at > (c.read ? 30 : c.tries > 2 ? 10 : 0.25) * DAY;
  const todo = list.filter((o) => old(cache[o.jid || o.url])).slice(0, max), sites = new Map();
  for (const o of todo) { const h = new URL(o.url).host; sites.set(h, [...(sites.get(h) || []), o]); }
  let read = 0;
  await http.mapLimit([...sites.values()], 6, async (site) => {
    for (const [i, o] of site.entries()) {
      const k = o.jid || o.url, tries = (cache[k]?.tries || 0) + 1;
      if (i) await new Promise((r) => setTimeout(r, pause));
      try { const f = judge(await text(o.url, o.board), grad); cache[k] = { at: now, ...(f.read ? {} : { tries }), ...f }; read += f.read; } catch (e) {
        if (/HTTP 429|rate-limited/.test(e.message)) return;
        cache[k] = { at: now, tries, read: 0, err: e.message.slice(0, 60) };
      }
    }
  });
  for (const [k, c] of Object.entries(cache)) if (now - c.at > 60 * DAY) delete cache[k];
  return { todo: todo.length, read };
}
