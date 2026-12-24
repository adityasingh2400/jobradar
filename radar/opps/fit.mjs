// A title does not say who may apply. For the postings that would make the front page, this reads the posting itself, once:
//   no       only for doctoral (or graduate) students, people already done with college, or people not in college
//   price    students need a leave of absence, or it asks for a graduate degree "or equivalent research"
//   under    undergraduates are named as welcome
//   from     it starts in the middle of a term ("available to work full-time starting January"), or on a fixed day before
//            his finals are over ("must be able to start on June 7")
//   pay, len, part    "$7,500 a month", "12 weeks", part-time is possible
// Nothing is guessed: when the text is not readable or not clear, the posting stays as it is.

import * as http from '../lib/http.mjs';
import { DAY } from './lib.mjs';

/** Every paragraph and bullet on a line of its own: "PhD in biology" in one bullet says nothing about the next. */
const lines = (h = '') => h.replace(/<(script|style|svg|noscript)[\s\S]*?<\/\1>/gi, ' ').split(/<\/(?:li|p|div|h\d|tr|section)>|<br\s*\/?>|\n/i).map(http.htmlText).filter(Boolean).join('\n');
const HTML = (h = '') => lines(/&lt;\w/.test(h) ? h.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&') : h); // Greenhouse sends its HTML escaped
const ld = (html) => { // many career sites carry the whole posting as structured data
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) try {
    const d = JSON.parse(m[1]), j = [d, ...(d['@graph'] || []), ...(Array.isArray(d) ? d : [])].find((x) => x?.['@type'] === 'JobPosting');
    if (j?.description) return HTML([j.description, j.qualifications, j.educationRequirements?.credentialCategory].filter((x) => typeof x === 'string').join('\n'));
  } catch { /* not this one */ }
  return '';
};

/** The text of one posting. '' when the site does not give it to a plain request. `board`: its Greenhouse board, for a posting shown on the company's own site. */
export async function describe(url, { board } = {}) {
  const get = (u, o) => http.json(u, { retries: 0, timeout: 15_000, ...o });
  let m;
  if (board && (m = url.match(/[?&]gh_jid=(\d+)/))) return HTML((await get(`https://boards-api.greenhouse.io/v1/boards/${board}/jobs/${m[1]}`)).content);
  if (/^https:\/\/go\.vansh\.nyc\//.test(url)) { // a public list's short links lead to the employer's page
    const to = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) }).then((r) => r.headers.get('location'), () => '');
    return to && /^https:/.test(to) && !/vansh\.nyc/.test(to) ? describe(to) : '';
  }
  if ((m = url.match(/greenhouse\.io\/(?:embed\/)?([\w-]+)\/jobs\/(\d+)/))) return HTML((await get(`https://boards-api.greenhouse.io/v1/boards/${m[1]}/jobs/${m[2]}`)).content);
  if ((m = url.match(/jobs\.ashbyhq\.com\/([^/]+)\/([0-9a-f-]{36})/i))) {
    const r = await get('https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting', { method: 'POST', body: { operationName: 'ApiJobPosting', variables: { organizationHostedJobsPageName: decodeURIComponent(m[1]), jobPostingId: m[2] }, query: 'query ApiJobPosting($organizationHostedJobsPageName: String!, $jobPostingId: String!) { jobPosting(organizationHostedJobsPageName: $organizationHostedJobsPageName, jobPostingId: $jobPostingId) { descriptionHtml compensationTierSummary } }' } });
    const p = r.data?.jobPosting;
    return p ? `${HTML(p.descriptionHtml || '')}\n${p.compensationTierSummary || ''}` : '';
  }
  if ((m = url.match(/jobs\.lever\.co\/([^/]+)\/([0-9a-f-]{36})/i))) { const j = await get(`https://api.lever.co/v0/postings/${m[1]}/${m[2]}`); return [j.descriptionPlain, ...(j.lists || []).map((l) => `${l.text}\n${HTML(l.content)}`), j.additionalPlain].join('\n'); }
  if ((m = url.match(/^https:\/\/([\w-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Za-z]{2}\/)?([^/]+)\/(job\/.+?)(?:\/apply)?(?:\?|$)/))) return HTML((await get(`https://${m[1]}.${m[2]}.myworkdayjobs.com/wday/cxs/${m[1]}/${m[3]}/${m[4]}`, { ua: http.READER })).jobPostingInfo?.jobDescription || '');
  if ((m = url.match(/apply\.careers\.microsoft\.com\/careers\/job\/(\d+)/))) return HTML((await get(`https://apply.careers.microsoft.com/api/pcsx/position_details?position_id=${m[1]}&domain=microsoft.com&hl=en`)).data?.jobDescription || '');
  if ((m = url.match(/^https:\/\/([\w-]+)\.eightfold\.ai\/careers\/job\/(\d+)/))) return HTML((await get(`https://${m[1]}.eightfold.ai/api/pcsx/position_details?position_id=${m[2]}&domain=${m[1]}.com&hl=en`)).data?.jobDescription || '');
  if ((m = url.match(/jobs\.apple\.com\/[^/]+\/details\/(\d+)/))) { const j = (await get(`https://jobs.apple.com/api/v1/jobDetails/${m[1]}?locale=en-us`)).res || {}; return ['jobSummary', 'description', 'responsibilities', 'minimumQualifications', 'preferredQualifications', 'educationAndExperience', 'additionalRequirements'].map((k) => HTML(typeof j[k] === 'string' ? j[k] : '')).filter(Boolean).join('\n'); }
  if (/linkedin\.com|jobright\.ai|simplify\.jobs|vansh\.nyc/.test(url)) return ''; // someone else's page about the posting
  if ((m = url.match(/metacareers\.com\/(?:v2\/)?jobs\/(\d+)/))) return ld(await http.text(`https://www.metacareers.com/profile/job_details/${m[1]}/`, { retries: 0, timeout: 15_000, headers: { accept: 'text/html,application/xhtml+xml', 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } }));
  const html = await http.text(url, { retries: 0, timeout: 15_000 });
  return ld(html) || lines(html);
}

const UNDER = /\b(bachelor|undergrad\w*|b\.?s\.?\b|b\.?a\.?\b(?! ?ck)|bs\/ms|rising (junior|senior)|junior|sophomore|(3rd|third)[- ]year|college student|associate'?s|no degree|any degree|self[- ]taught)/i;
// Only what is stated as a condition counts. "Alongside fellow doctoral candidates" is colour, "PhD preferred" is a wish.
const D = String.raw`(ph\.?\s?ds?|doctora(l|te)s?)`;
const PHD = new RegExp([
  String.raw`\b(enrolled|pursuing|working towards?|studying for|accepted|admitted|complet(ing|ed)|finished|registered|current(ly)?|must|required?|requires|minimum|hold)\b[^.\n]{0,90}\b${D}\b`,
  String.raw`\b(enrolled|enrollment|pursuing)\b[^.\n]{0,220}\b${D}\b`, // the field of study can take a whole line
  String.raw`\b${D}( students?| candidates?| degree)? (only|required|is required|are required)\b`,
  String.raw`\bfor (recent(ly)?[- ]\w+,?( or soon-to-graduate,?)? )?${D}( students?| candidates?| graduates?)?\b`,
].join('|'), 'i');
const GRAD = /\b(enrolled|pursuing|complet(ing|ed)|finished|hold)\b[^.\n]{0,60}\b(master'?s|m\.?s\.?|graduate degree|graduate program|advanced degree)\b|\b(enrolled|enrollment|pursuing)\b[^.\n]{0,220}\b(master'?s|graduate)( or (doctorate|doctoral|ph\.?d\.?))?[- ](level|degree|program|student)/i;
const WISH = /prefer|a plus|bonus|nice to have|ideal|desired|alongside/i, EQUAL = /equivalent|or similar|comparable|exceptional candidates/i;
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

const plain = (n) => (n >= 1000 ? Math.round(n).toLocaleString('en-US') : String(n % 1 ? Number(n.toFixed(2)) : n));
const UNIT = { h: ['an hour', 15, 260], w: ['a week', 400, 12_000], m: ['a month', 1500, 40_000] };
const PAY = /\$\s?(\d[\d,]*(?:\.\d+)?)\s*(k)?(?:\s*(?:usd)?\s*(?:-|–|—|to)\s*\$?\s?(\d[\d,]*(?:\.\d+)?)\s*(k)?)?\s*(?:usd\s*)?(?:\/|per|an?|each)?\s*(hour|hr|week|wk|month|mo)(?:ly)?\b/gi;
const LEN = /\b(\d{1,2})(?:\s?(?:-|–|—|to)\s?(\d{1,2}))?(?:\s|-)?(week|month)s?\b/gi;
/** Pay and length, when the text states them. */
export function facts(text) {
  const out = {}, val = (s, k) => Number(s.replace(/,/g, '')) * (k ? 1000 : 1);
  for (const m of text.matchAll(PAY)) {
    const [per, min, max] = UNIT[m[5][0].toLowerCase()], lo = val(m[1], m[2] || m[4]), hi = m[3] ? val(m[3], m[4]) : lo;
    if (lo < min || hi > max || hi < lo) continue;
    out.pay = `$${plain(lo)}${hi > lo ? ` to $${plain(hi)}` : ''} ${per}`;
    break;
  }
  for (const m of text.matchAll(LEN)) {
    const lo = Number(m[1]), hi = Number(m[2] || m[1]), week = /w/i.test(m[3][0]);
    if (lo < (week ? 6 : 2) || hi > (week ? 40 : 12)) continue;
    if (!/program|fellowship|residency|resident|internship|intern\b|research|mentor|cohort|full[- ]time|commit/i.test(text.slice(Math.max(0, m.index - 70), m.index + m[0].length + 60))) continue;
    if (/last|past|first|probation|notice|vacation|leave|raised/i.test(text.slice(Math.max(0, m.index - 30), m.index))) continue;
    out.len = `${lo}${hi > lo ? ` to ${hi}` : ''} ${m[3].toLowerCase()}s`;
    break;
  }
  if (/\b(part|half)[- ]time (or|and|\/)|\b(half|part)\/full[- ]time|either a part[- ]time|\bor part[- ]time|(20|twenty)\+? (or more )?hours (a|per) week/i.test(text)) out.part = 1;
  return out;
}

/** Undergraduates are named, as students: "pursuing a bachelor's", "undergrads welcome". */
const under2 = (wants) => wants.some((l) => /\bundergrad\w*|\bbachelor/i.test(l) && /welcome|open to|eligible|pursuing|enrolled|student|encourage/i.test(l) && !/completed|holds?\b|have a/i.test(l));

/** Open to the students of one school, not his: "exceptional University of Waterloo co-op students". */
const ONLY = /\b(looking for|seeking|recruiting|only|exclusive(ly)?|reserved|restricted|limited to|eligible for|must be|currently enrolled|open to)\b/i;
const SCHOOL = /\b(University|College|Institute) of (?!Technology)[A-Z][\w'-]+( [A-Z][\w'-]+)?|\b([A-Z][\w'-]+ ){1,2}(University|College)\b|\b(UIUC|Georgia Tech|Virginia Tech|Caltech|MIT)\b/g;
const NOT_A_SCHOOL = /^(An?|The|Any|Your|Our|This|Accredited|American|Canadian|U\.?S\.?|State|Local|Major|Top|Leading|Graduate|Research|Four-Year|Community|Current|Junior|Recognized|International|Is|At|In)\b/i;
function oneSchool(l) {
  if (!ONLY.test(l) || !/\b(students?|co-?op|undergrad\w*|work term)\b/i.test(l) || /such as|\blike\b|e\.g\.|similar|including|other (universit|school)|prefer|a plus/i.test(l)) return '';
  const names = [...new Set((l.match(SCHOOL) || []).map((n) => n.trim()).filter((n) => !NOT_A_SCHOOL.test(n)))];
  return names.length === 1 && !/California|Santa Barbara/i.test(names[0]) ? names[0] : '';
}

// "Slack Research, Undergrad" is a job of interviewing people. The title does not say so, the posting does.
const USERS = /\b(hiring|seeking|looking for|join(ing)? (us|our team|the team) as|as an?)\b[^.\n]{0,30}\b(user|ux|user experience|market|consumer|policy) research(er)?\b( intern\w*)?/i, BUILDS = /\b(pytorch|software engineer\w*|machine learning engineer\w*|train(ing)? (large )?(language )?models)\b/i;
const STARTS = /\b(?:start(?:s|ing)?(?: date)?|begin(?:s|ning)?)\b[^.\n]{0,25}\b(january|february|march|april)\b/i;
/** A full-time internship that can only start between January and April, in the middle of school. */
function midTerm(text, wants) {
  if (!/\bfull[- ]time\b|\b40 hours\b/i.test(text)) return '';
  const l = wants.find((x) => STARTS.test(x) && /\b(must|available|availability|start date|internship (period|work period|dates?)|program (starts|begins))\b/i.test(x) && !/between|cohort|or later|flexible|application|summer|\bmay\b|\bjune?\b/i.test(x));
  return l ? l.match(STARTS)[1].replace(/^./, (c) => c.toUpperCase()) : '';
}

const DAY1 = /\b(?:must|required|need|able|available|expected)\b[^.\n]{0,70}\b(?:start|begin|join)\b[^.\n]{0,45}\b(may|june) (\d{1,2})(?:st|nd|rd|th)?\b/i;
/** "Must be able to start internship on June 7, 2027", while his last exam is on `end` ("2027-06-11"). Two start days to pick from are no problem. */
function dayOne(wants, end) {
  const l = wants.find((x) => DAY1.test(x) && !/\bor\b|flexib|\bafter\b|or later|earliest|as early as|between|apply|application|deadline|graduat/i.test(x));
  if (!l) return '';
  const [, mo, d] = l.match(DAY1), at = `${end.slice(0, 4)}-${mo.toLowerCase() === 'may' ? '05' : '06'}-${d.padStart(2, '0')}`;
  const days = new Set(wants.filter((x) => /\b(start|begin|cohort|session|runs?)\b/i.test(x)).flatMap((x) => [...x.matchAll(/\b(may|june) (\d{1,2})\b/gi)].map((m) => m[0].toLowerCase())));
  return days.size === 1 && at <= end ? `${mo.replace(/^./, (c) => c.toUpperCase())} ${Number(d)}` : '';
}

/** What the text asks for. `grad` is when he finishes ("2028-06"), `end` the last day of the school year before the summer. */
export function judge(text, grad = '2028-06', end = '2027-06-11') {
  text = text.replace(/[‘’]/g, "'");
  if (text.length < 300) return { read: 0 };
  const out = { read: 1, ...facts(text) }, wants = text.split(/\n+|(?<=[.;])\s+/);
  const no = (why, line = '') => ({ ...out, no: why, line: line.trim().slice(0, 200) });
  // "pay depends on the degree program (PhD, Master's, Bachelor's)" says nothing about who may apply
  const under = wants.some((l) => UNDER.test(l) && /degree|enrolled|pursuing|student|program|graduat|junior|senior|undergrad|welcome|open to/i.test(l) && !/\b(pay|salary|compensation|offer)\b[^\n]*\b(determined|depend\w*|based on|factors|vary|varies)\b/i.test(l));
  const phd = wants.find((l) => PHD.test(l) && !UNDER.test(l) && !WISH.test(l));
  const ms = wants.find((l) => GRAD.test(l) && !UNDER.test(l) && !WISH.test(l));
  if (!under && phd && !EQUAL.test(phd)) return no('PhD students only', phd);
  if (!under && ms && !EQUAL.test(ms)) return no('Graduate students only', ms);
  // done with college by the time it starts: a residency for new graduates, not for someone going back to school
  const done = !under2(wants) && wants.find((l) => /\b(complet(ed|ion of)|earned|received|obtained|hold|have)\b[^.\n]{0,60}\b(bachelor|undergraduate|b\.?s\.?|degree)[^.\n]{0,90}\b(by|before|prior to|at the time of)\b[^.\n]{0,50}\b(start|program|residency|join|employment|20\d\d)/i.test(l) && !WISH.test(l));
  if (done) return no('Needs a finished degree', done);
  const away = wants.find((l) => /\bcan(not|'t) be (currently )?enrolled\b|\bnot (currently )?enrolled in (a |an )?(college|university|degree)/i.test(l));
  if (away) return no('Not for people in college', away);
  const one = wants.find(oneSchool);
  if (one) return no(`Only for students of ${oneSchool(one)}`, one);
  const users = !BUILDS.test(text) && wants.find((l) => USERS.test(l));
  if (users) return no('User research, not engineering', users);
  const last = latestGrad(text), his = Date.UTC(Number(grad.slice(0, 4)), Number(grad.slice(5)) - 1, 1);
  if (last && last < his - 20 * DAY) return no(`For people who graduate by ${new Date(last).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })}`);
  const leave = wants.find((l) => LEAVE.test(l) && /student|universit|school|enroll|studies|degree|graduat/i.test(l)); // not the staff benefit
  if (leave) { out.price = 'Students need a leave of absence'; out.line = leave.trim().slice(0, 240); }
  else if (!under && (phd || ms)) { out.price = 'Asks for a graduate degree or equal research'; out.line = (phd || ms).trim().slice(0, 240); }
  if (under2(wants)) out.under = 1;
  const from = midTerm(text, wants) || dayOne(wants, end);
  if (from) out.from = from;
  return out;
}

export const FIT_RULES = 7; // raise it when postings are read differently
/**
 * Reads the postings near the top that were not read yet, one at a time per site. `cache` is kept by id: what a posting asks
 * for rarely changes, so it is read again after a month. A site that says "too fast", or turns us away, is left alone until
 * the next run, and that is no mark against its postings.
 */
export async function readFits(list, cache, { grad, end, max = 24, now = Date.now(), text = describe, pause = 1500 } = {}) {
  const old = (c) => !c || c.v !== FIT_RULES || /HTTP refused/.test(c.err || '') || now - c.at > (c.read ? 30 : c.tries > 2 ? 10 : 0.25) * DAY;
  const todo = list.filter((o) => old(cache[o.jid || o.url])).slice(0, max), sites = new Map();
  for (const o of todo) { const h = http.limiterKey(new URL(o.url).host); sites.set(h, [...(sites.get(h) || []), o]); }
  let read = 0;
  await http.mapLimit([...sites.values()], 6, async (site) => {
    for (const [i, o] of site.entries()) {
      const k = o.jid || o.url, tries = (cache[k]?.tries || 0) + 1;
      if (i) await new Promise((r) => setTimeout(r, pause));
      try {
        const f = judge(await text(o.url, o), grad, end);
        cache[k] = { v: FIT_RULES, at: now, ...(f.read ? {} : { tries }), ...f };
        read += f.read;
      } catch (e) {
        if (/HTTP 429|HTTP refused|rate-limited/.test(e.message)) return;
        cache[k] = { v: FIT_RULES, at: now, tries, read: 0, err: e.message.slice(0, 60) };
      }
    }
  });
  for (const [k, c] of Object.entries(cache)) if (now - c.at > 60 * DAY) delete cache[k];
  return { todo: todo.length, read };
}
