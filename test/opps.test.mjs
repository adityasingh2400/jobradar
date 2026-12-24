// Opportunity radar: node test/opps.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normName, cleanUrl, prizeOf, highSchoolOnly, deadlineOf, startOf, hostTier, pageState, announces, postId, linkKey, DAY } from '../radar/opps/lib.mjs';
import { merge, score, pick, internships, alive, fromWatch, unsure, expected, boardPrograms, watchFor, clash, mark, nameMarks, namesIn, coOf } from '../radar/opps/rank.mjs';
import { fromAiSafety, fromApart, fromHiring, fromConferences, fromContests, fromMind, fromCampus, workshops } from '../radar/opps/sources.mjs';
import { judge, latestGrad, readFits } from '../radar/opps/fit.mjs';
import { check } from '../radar/opps/scout.mjs';
import { watchPages } from '../radar/opps/collect.mjs';
import { others } from '../radar/opps/xweb.mjs';
const cfg = JSON.parse(readFileSync(new URL('../config/opps.json', import.meta.url)));
const now = Date.parse('2026-12-20T12:00:00Z'), on = (d) => Date.parse(d + 'T17:00:00Z');

assert.equal(normName('LA Hacks 27'), normName('LA Hacks 2027'));
assert.equal(normName('SB Hacks XIII'), 'sb hacks');
assert.equal(cleanUrl('http://lu.ma/abcd?tk=SECRET&utm_source=x'), 'https://luma.com/abcd'); // personal invite tokens never leave
assert.equal(cleanUrl('javascript:alert(1)'), null);

assert.equal(prizeOf('Win from a $25,000 cash prize pool'), 25000);
assert.equal(prizeOf('over $1M+ in prizes'), 1e6);
assert.equal(prizeOf('1st prize: $5,000 in API credits'), 0);
assert.equal(prizeOf('The winning startup raised $40M in its Series B'), 0);
assert.equal(prizeOf('Tickets are $20'), 0);

assert.ok(highSchoolOnly('A hackathon for high school students only'));
assert.ok(highSchoolOnly('Open to grades 9-12'));
assert.ok(!highSchoolOnly('Open to all college students. High school students welcome too.'));

assert.equal(new Date(deadlineOf('Applications close January 3 at 11:59 PM', now)).toISOString().slice(0, 10), '2027-01-04'); // 11:59 PM Pacific
assert.equal(new Date(deadlineOf('Apply by Jan 31, 2027', now)).toISOString().slice(0, 10), '2027-02-01');
assert.equal(deadlineOf('The event is on January 9', now), null);

assert.equal(hostTier(['Claude Code Hackathon'], cfg.hosts).tier, 'S');
assert.equal(hostTier(['We meta-analyse data', 'neo-noir jam'], cfg.hosts), null); // everyday words are not companies
assert.equal(hostTier(['Agentic Night', 'AWS Builder Loft'], cfg.hosts), null); // a venue is not a host
assert.equal(hostTier(['VibeCode Lab "Google" - Learn AI'], cfg.hosts), null);

const ev = (o) => ({ kind: 'hackathon', org: '', url: 'https://luma.com/' + o.title.replace(/\W/g, ''), start: on('2027-01-29'), city: 'San Francisco, CA', mode: 'in person', prize: 0, src: 'luma', hosts: [], ...o });
const m = merge([[ev({ title: 'LA Hacks 2027', src: 'scout', deadline: on('2027-02-20'), start: on('2027-04-16'), url: 'https://apply.lahacks.com' })], [ev({ title: 'LA Hacks 27', src: 'mlh', start: on('2027-04-16'), url: 'https://lahacks.com' })]], cfg, now);
assert.equal(m.length, 1); assert.equal(m[0].deadline, on('2027-02-20')); assert.deepEqual(m[0].srcs, ['scout', 'mlh']); assert.equal(m[0].watch.n, 'LA Hacks');
assert.equal(merge([[ev({ title: 'Old', start: on('2026-12-01') }), ev({ title: 'Late', deadline: on('2026-12-19') }), ev({ title: 'Full', closed: true }), ev({ title: 'Teens', hs: true })]], cfg, now).length, 0);
assert.equal(alive({ rolling: true }, now), true);

const S = (o) => { const [x] = merge([[ev(o)]], cfg, now); return score(x, cfg, now); };
assert.ok(S({ title: 'OpenAI Codex Hackathon' }) > S({ title: 'Community Hackathon' }) + 30);
assert.ok(S({ title: 'Claude Hackathon' }) > S({ title: 'Claude Hackathon Dallas', city: 'Dallas, TX' }) + 30);
// release first: just opened beats the same thing opened last month; the day of the event counts for nothing
assert.ok(S({ title: 'OpenAI Hackathon', opened: now - 3 * 3_600_000 }) > S({ title: 'OpenAI Hackathon', opened: now - 30 * DAY }) + 25);
assert.equal(S({ title: 'OpenAI Hackathon', start: now + 4 * DAY }), S({ title: 'OpenAI Hackathon', start: now + 60 * DAY }));
assert.ok(S({ title: 'OpenAI Hackathon', opened: now - 30 * DAY }) > S({ title: 'Community Hackathon', opened: now - 3_600_000 })); // new is no excuse for minor
assert.ok(S({ title: 'Community Hackathon', deadline: now + 2 * DAY }) > S({ title: 'Community Hackathon', deadline: now + 50 * DAY }));

const job = (o) => ({ id: o.t, c: 'Acme', u: 'https://x.co/' + o.t, l: ['San Francisco, CA'], fs: now - DAY, st: 'open', rg: 'us', s: 'Summer 2027', k: ['swe'], tr: 'S', dg: '', hd: 1, ...o });
const jobs = [job({ t: 'Software Engineer Intern' }), job({ t: 'Software Engineer Intern PhD', dg: 'phd' }), job({ t: 'Product Manager Intern' }), job({ t: 'Done Software Intern' }), job({ t: 'Closed Software Intern', st: 'closed' }), job({ t: 'Software Intern Toronto', l: ['Toronto, ON, Canada'] })];
assert.deepEqual(internships(jobs, cfg, (j) => j.id.startsWith('Done'), now).map((j) => j.title), ['Software Engineer Intern']);

const many = [...Array(9)].map((_, i) => ({ kind: 'internship', org: 'C' + i, title: 't' + i, score: 99 - i })).concat([{ kind: 'hackathon', title: 'h1', score: 50 }, { kind: 'fellowship', title: 'f1', score: 45 }]);
assert.deepEqual(pick(many, 4).map((o) => o.kind), ['internship', 'internship', 'hackathon', 'fellowship']);

const f = (o) => ({ title: 'X', kind: 'fellowship', org: 'Y', url: 'https://y.com/a', deadline: '2027-01-31', start: null, evidence: 'Apply by January 31', tier: 'A', status: 'open', ...o });
const c = await check([f({}), f({ title: 'past', deadline: '2026-12-01' }), f({ title: 'guess', evidence: '' }), f({ title: 'dateless', deadline: null }), f({ title: 'closed', status: 'closed' }), f({ title: 'js', url: 'javascript:1' })], { now, head: async () => true });
assert.deepEqual(c.keep.map((x) => x.title), ['X']); assert.equal(c.dropped.length, 5);
const d = await check([f({ opened: '2026-12-19' }), f({ opened: '2026-12-20' }), f({ opened: '2027-03-01' }), f({ deadline: null, opened: '2026-12-18' })], { now, head: async () => true });
assert.ok(d.keep[0].opened < now && d.keep[0].opened > now - 2 * DAY); assert.ok(d.keep[1].opened <= now); assert.equal(d.keep[2].opened, null); assert.equal(d.keep.length, 4);

assert.equal(pageState('SB Hacks XIII Jan 9-10 APPLY NOW Sponsor'), 'open');
assert.equal(pageState('Applications are closed! See you in 2027'), 'shut');
assert.equal(pageState('Applications open soon. Apply here when they do.'), 'shut');
assert.equal(pageState('Registration opens in January'), 'shut');
assert.equal(pageState('A weekend of building'), '?');
assert.ok(announces({ by: 'OpenAIDevs', text: 'Announcing the Codex hackathon in SF. Register here' }, cfg.hosts));
assert.ok(!announces({ by: 'someone', text: 'I won my school hackathon, so happy' }, cfg.hosts));

// a flagship page: first sight is no news, then closed → open is, once, and only if a second read agrees
const wcfg = { watch: [{ n: 'Neo Scholars', t: 'S', u: 'https://neo.com' }] }, st = {}, pad = ' A program for students.'.repeat(30);
const see = async (texts, t) => watchPages(wcfg, st, { now: now + t, read: async () => ({ text: texts.length > 1 ? texts.shift() : texts[0], render: false }) });
assert.equal((await see(['Applications are closed.' + pad], 0)).opened.length, 0);
assert.equal((await see(['Apply now!' + pad], 60_000)).read, 0); // not due yet
assert.equal((await see(['Apply now!' + pad, 'Applications are closed.' + pad], DAY)).opened.length, 0);
assert.equal((await see(['Apply now! Deadline January 20.' + pad], 2 * DAY)).opened[0].deadline > now, true);
assert.equal((await see(['Apply now! Deadline January 20.' + pad], 3 * DAY)).opened.length, 0);
const broken = {}; const fail = (t) => watchPages(wcfg, broken, { now: now + t, read: async () => { throw new Error('HTTP 429'); } });
await fail(0); assert.equal((await fail(3_600_000)).read, 0); assert.equal((await fail(3 * 3_600_000)).read, 1); // backs off

// the X browser quits after reading, unless he has a page of his own open in it
const page = (url, id = 'a') => ({ type: 'page', url, id });
assert.equal(others([page('about:blank'), page('chrome://newtab/'), { type: 'browser_ui', url: 'chrome://omnibox-popup.top-chrome/', id: 'b' }]).length, 0);
assert.equal(others([page('https://x.com/search?q=a', 'ours')], new Set(['ours'])).length, 0);
assert.equal(others([page('about:blank'), page('https://x.com/login', 'his')], new Set(['ours'])).length, 1);

// ---------- facts first: what is open, what is not, and how it is known ----------
const day = (t) => (t ? new Date(t - DAY / 2).toISOString().slice(0, 10) : null);
for (const [text, want] of [['27 January 2027 is the deadline. Applications close 27 January 2027', '2027-01-27'], ['Closes Jan 10', '2027-01-10'], ['Submissions due February 1, 2027 (AoE)', '2027-02-01'], ['Apply by December 31', '2026-12-31']]) assert.equal(day(deadlineOf(text, now)), want, text);
assert.equal(startOf('Decisions: By January 15th Program start : January 21st Program end : April 2nd', now), on('2027-01-21'));
assert.equal(startOf('Applications start January 4', now), null); // that is not the first day of the program
assert.equal(pageState('Applications for the Summer 2026 program are now officially closed. Apply now'), 'shut');
assert.equal(pageState('Applications for the Summer 2027 program are now open'), 'open');

// one posting, many links
const gh = 'gh:5183051008';
assert.equal(postId('https://job-boards.greenhouse.io/anthropic/jobs/5183051008'), gh);
assert.equal(postId('https://www.anthropic.com/careers/jobs?gh_jid=5183051008&utm=x'), gh);
assert.equal(postId('https://job-boards.greenhouse.io/embed/job_app?for=anthropic&token=5183051008'), gh);
assert.equal(postId('https://jobs.ashbyhq.com/Preference-Model/07bb70fd-6851-4991-9f09-266a4eb44fa4/application'), 'ashby:07bb70fd-6851-4991-9f09-266a4eb44fa4');
assert.equal(postId('https://example.com/jobs/123'), '');
assert.equal(linkKey('https://www.x.org/a/?utm_source=q'), linkKey('http://x.org/a'));

const W = { near: cfg.near, hosts: cfg.hosts, terms: cfg.terms, watch: [
  { n: 'MATS', k: 'fellowship', t: 'S', v: 22, u: 'https://matsprogram.org', apply: 'https://matsprogram.org/apply', deadline: '2027-01-11T07:59:00Z', start: '2027-06-01', city: 'Berkeley, CA', title: 'MATS Summer 2027' },
  { n: 'Lab Fellows', k: 'fellowship', t: 'S', v: 20, u: 'https://lab.ai', post: 'gh:lab:5183051008', apply: 'https://boards.greenhouse.io/lab/jobs/5183051008' },
  { n: 'Lab Fellows, Safety', k: 'fellowship', t: 'S', u: 'https://lab.ai/s', post: 'gh:lab:999999999' },
  { n: 'Old Prize', k: 'competition', t: 'A', u: 'https://old.org', deadline: '2026-11-01T00:00:00Z' },
  { n: 'Next Residency', k: 'residency', t: 'S', u: 'https://next.ai', expect: '2027-01-07' },
  { n: 'Far Residency', k: 'residency', t: 'S', u: 'https://far.ai', expect: '2028-01-07' },
  { n: 'Seems Open', k: 'program', t: 'A', u: 'https://seems.org' },
  { n: 'Was Open', k: 'hackathon', t: 'A', u: 'https://was.org', open: true, start: '2027-02-12' }] };
const names = (l) => l.map((o) => o.title);
assert.deepEqual(names(fromWatch(W, { 'Lab Fellows': 'open', 'Lab Fellows, Safety': 'gone' }, now)), ['MATS Summer 2027', 'Lab Fellows', 'Was Open']);
assert.deepEqual(names(fromWatch(W, {}, now, { 'Was Open': { st: 'shut' } })), ['MATS Summer 2027']); // never "open" on a guess
assert.equal(watchFor({ title: 'Lab Fellows, Safety and more', url: 'https://z.com' }, W).n, 'Lab Fellows, Safety'); // the longest name wins
assert.equal(watchFor({ title: 'Something else', url: 'https://lab.ai/careers?gh_jid=5183051008' }, W).n, 'Lab Fellows'); // or the same posting
assert.deepEqual(unsure(W, { 'Seems Open': { st: 'open' }, MATS: { st: 'open' } }, new Set(['MATS']), now).map((w) => w.n), ['Seems Open']);
assert.equal(unsure(W, { 'Seems Open': { st: 'open', asked: now - DAY } }, new Set(), now).length, 0);
assert.deepEqual(expected(W, new Set(), now).map((w) => w.n), ['Next Residency']);

// what leads to a lab outranks a famous name on an ordinary role, also a month after it opened
const [mats] = merge([fromWatch(W, {}, now)], W, now), jobsOf = (o) => internships([job(o)], cfg, undefined, now);
assert.equal(jobsOf({}).length, 1);
for (const o of [{ s: 'Spring 2027' }, { s: 'Winter 2027' }, { t: 'Graduate AI Software Engineer Intern' }, { t: 'Technical Animator Intern' }, { t: 'Product Analyst Intern' }, { t: 'Research Pathology Intern' }]) assert.equal(jobsOf(o).length, 0, JSON.stringify(o)); // full time during school, or not his
assert.equal(jobsOf({ t: 'Software Engineer Intern, Undergraduate/Graduate' }).length, 1);
assert.equal(jobsOf({ t: 'Quantitative Analyst Intern' }).length, 1);
{ // applied to on the company's own board, then listed elsewhere under a slightly different name: still handled
  const a = job({ id: 'own', c: 'Collaborative Robotics', t: 'SWE Intern, Agentic Robotics - Rising Senior', u: 'https://jobs.ashbyhq.com/cobot/1' }), b = job({ id: 'list', c: 'CoBot', t: 'SWE Intern, Agentic Robotics - Rising Senior Undergraduate', u: 'https://jobright.ai/jobs/info/1' });
  assert.equal(internships([a, b], cfg, undefined, now).length, 1);
  assert.equal(internships([a, b], cfg, (j) => j.id === 'own', now).length, 0);
  assert.equal(internships([{ ...a, c: 'Echo Neurotechnologies', t: 'ML Intern' }, { ...b, c: 'Kaon', t: 'ML Intern' }], cfg, undefined, now).length, 1); // renamed, still one company
  const two = [{ ...b, id: 'li', u: 'https://www.linkedin.com/jobs/view/1', pa: now - 3_600_000 }, a], [one, ...rest] = internships(two, cfg, undefined, now);
  assert.deepEqual([one.url, one.jid, rest.length], [a.u, 'own', 0]); // the newer one is on LinkedIn, the link still goes to the company's own page
}
const val = jobsOf({ t: 'Chassis Validation Software Intern', c: 'Tesla', pa: now - 3 * DAY })[0];
assert.ok(score(mats, W, now) > score(val, cfg, now) + 20, 'MATS above a validation internship');
assert.ok(score(jobsOf({ t: 'Software Engineer Intern', pa: now - 3_600_000 })[0], cfg, now) > score(jobsOf({ t: 'Software Engineer Intern', pa: now - 15 * DAY })[0], cfg, now) + 20);
assert.equal(jobsOf({ t: 'Software Engineer Intern', pa: now - 60 * DAY }).length, 0);
assert.equal(jobsOf({ t: 'Software Engineer Intern', c: cfg.evergreen[0], pa: now - 60 * DAY }).length, 1); // some are worth it for as long as they are open
{ // a big name that is not settled: open is open. Otherwise an opening is only worth it while it is new
  const old = (o, dealt) => internships([job({ t: 'Software Engineer Intern', tr: 'S', c: 'Apple', s: 'Summer', src: { apple: { o: 1, ls: now } }, pa: now - 200 * DAY, ...o })], cfg, undefined, now, dealt).length;
  assert.deepEqual([old({}, () => false), old({}, () => true), old({})], [1, 0, 0]);
  assert.equal(old({ tr: 'A' }, () => false), 0); // only the biggest names
  assert.equal(old({ src: { simplify: { o: 1, ls: now } } }, () => false), 0); // and only while their own board still has it
  assert.equal(old({ t: 'Business Intern' }, () => false), 0); assert.equal(old({ pa: now - 300 * DAY }, () => false), 0); // last year's summer
  assert.equal(coOf('Palantir'), coOf('Palantir Technologies'));
}
assert.equal(jobsOf({ t: 'Software Engineer Intern', b: 1 })[0].opened, null); // first seen under new rules is not "just opened"

// programs on job boards: one line each, and never a doctoral one
const prog = (t, o = {}) => job({ t, s: '', k: ['prog'], ...o });
assert.deepEqual(boardPrograms([prog('AI Residency - Speech'), prog('AI Residency - Vision'), prog('Research Fellow PhD', { dg: 'phd' }), prog('Software Engineer')], cfg, undefined, now).map((o) => [o.title, o.note]), [['Acme: AI Residency', '2 teams are looking']]);

// school: a full-time program in person that starts in the middle of a term is not free to him, and says so
const at = (start, o = {}) => clash({ kind: 'fellowship', mode: 'in person', start: on(start), ...o }, cfg);
assert.ok(at('2027-02-01').days > 21); assert.ok(at('2027-06-01').days < 21); assert.equal(at('2027-06-14'), null);
assert.equal(at('2027-02-01', { note: 'Part-time, paid' }), null); assert.equal(at('2027-02-01', { mode: 'online' }), null); assert.equal(at('2027-02-01', { kind: 'hackathon' }), null);

// ---------- who may apply, in the posting's own words ----------
const pad2 = ' We build things that matter to people and we do it together in small teams.'.repeat(6);
for (const [text, want] of [
  ['Required: Accepted or currently enrolled in a PhD program in Computer Science.', 'no'], ['Must be a current PhD student in machine learning', 'no'], ['Pursuing a Master’s or PhD degree in Computer Science', 'no'], ['Enrolled in a Master’s degree program in Statistics.', 'no'],
  ['Alongside fellow doctoral candidates and some of the world’s best researchers, interns learn.', ''], ['Currently pursuing a Bachelor’s, Master’s or PhD in Computer Science.', ''], ['PhD preferred but not required.', ''], ['Pursuing a BS/MS in Computer Science. PhD candidates welcome.', ''], ['Currently enrolled in an undergraduate or graduate program', ''],
  ['Graduating between December 2026 and June 2027.', 'no'], ['Must be graduating in 2027', 'no'], ['Expected graduation date of December 2027 or later.', ''], ['Graduating between December 2027 and June 2028', ''], ['Expected graduation in Spring 2028', ''],
  ['Current students need an approved leave of absence of one year.', 'price'], ['We provide equal opportunity and leave of absence benefits to staff.', '']]) { const r = judge(text + '\n' + pad2, '2028-06'); assert.equal(r.no ? 'no' : r.price ? 'price' : '', want, text); }
// what he already dealt with is recognised by fingerprint alone
{
  const kept = new Set(['sb hacks', 'grok campus leads', 'pennapps'].flatMap(nameMarks)), is = (t) => namesIn(t).some((s) => kept.has(mark(s)));
  assert.ok(is('SB Hacks XIII') && is('PennApps XXVII') && is('SpaceXSI Grok Campus Leads, spring 2027'));
  assert.ok(!is('LA Hacks 2027') && !is('TreeHacks 2027') && !is('Campus Leads'));
  assert.ok([...kept].every((k) => /^[0-9a-f]{12}$/.test(k)), 'no name in plain text');
}
// what a posting says of itself
const said = (t) => { const { read, line, ...f } = judge(t + '\n' + pad2, '2028-06'); return f; };
assert.deepEqual(said('Strong undergrads, grad students, and self-taught builders are all welcome. On-site, half/full-time for the term. Salary: $4,000 month'), { pay: '$4,000 a month', part: 1, under: 1 });
assert.deepEqual(said('Over the course of 12 weeks, you will be paired with a mentor on your research. Commit at least 20 hours a week. Base Salary $7500/month'), { pay: '$7,500 a month', len: '12 weeks', part: 1 });
assert.deepEqual(said('Currently pursuing a Bachelor\'s degree. The hourly rate range is $45- $65 per hour. Go live in as little as 4 weeks'), { pay: '$45 to $65 an hour', under: 1 });
assert.equal(said('This fellowship is for PhD students and postdocs who want to turn questions into evaluations.').no, 'PhD students only');
assert.equal(said('A recently completed PhD in Computer Science, or a defense expected soon.').no, 'PhD students only');
assert.equal(said('Candidates cannot be enrolled in an accredited U.S. university').no, 'Not for people in college');
assert.equal(said("We're looking for exceptional University of Waterloo co-op students who want to work on the systems that run frontier models.").no, 'Only for students of University of Waterloo');
for (const t of ['Must be enrolled in an Accredited University as a student.', 'We are looking for students from Stanford University, Duke University and others.', 'Open to students at UC Santa Barbara and the University of California only.', 'Founded at Stanford University, we are looking for curious interns.']) assert.equal(said(t).no, undefined, t);
assert.match(said('Currently pursuing or recently completed a graduate degree (MS or PhD, or equivalent research experience)').price, /or equal research/);
assert.equal(said('We raised $30M at a $300M valuation. $5 a month plan.').pay, undefined);
// a job of interviewing people, and a summer job that starts in January: only the posting says so
assert.equal(said('We are hiring a User Research Intern for Summer 2027 to help design the future of Slack!').no, 'User research, not engineering');
assert.equal(said('As a user research engineer you will train models in PyTorch.').no, undefined);
assert.equal(said('Work with user researchers and designers on new features.').no, undefined);
assert.equal(said('Internship Work Period: Must be available to work starting January 2026 and full-time during a 10-12 week period.').from, 'January');
for (const t of ['Internship Work Period: Must be available to work full-time during a 10-12 week period starting May or June.', 'Start dates for this full-time role are typically between January and August 2027.', 'This is a full-time internship. Applications are reviewed starting in January.', 'Must be available to work part-time starting February.']) assert.equal(said(t).from, undefined, t);
// a first day that nobody can move, before his last exam
assert.equal(said('Interest in the financial markets. Must be able to start internship on June 7, 2027.').from, 'June 7');
for (const t of ['Must be able to start internship on June 14, 2027.', 'Must be able to start on May 24 or June 21, 2027.', 'You must be available for one of our cohorts. Cohort 1 must start on May 24, 2027. Cohort 2 must start on June 21, 2027.', 'You must apply before June 7 to be able to start in the fall.', 'The team will begin a new project in June 7 countries.']) assert.equal(said(t).from, undefined, t);
{ // a posting shown on the company's own site is read from its Greenhouse board
  const seen = []; await readFits([{ jid: 'gh:8052083', url: 'https://www.hrt.com/careers/job/?gh_jid=8052083', board: 'wehrtyou' }], {}, { grad: '2028-06', now, pause: 0, text: async (u, o) => { seen.push(o.board); return ''; } });
  assert.deepEqual(seen, ['wehrtyou']);
}
// the field of study can take a whole line, and a pay paragraph that lists every degree does not open the door
assert.match(said('Current enrollment in a Computer Science, Electrical Engineering or Robotics with emphasis on AI, Machine Learning and Computer Vision or related degree-seeking program at the Master\u2019s or Doctorate level.\nActual pay will be determined based on several factors, including degree-seeking academic program (PhD, Master\u2019s, Bachelor\u2019s, etc).').no, /students only/);
assert.equal(said('Currently enrolled in a degree program in Computer Science or a related field at the Bachelor\u2019s, Master\u2019s or Doctorate level.').no, undefined);
assert.equal(judge('short').read, 0); assert.equal(latestGrad('graduating December 2027 or later'), 0);
const fits = {}, seenUrls = [], list = ['a', 'b', 'c'].map((x) => ({ jid: x, url: 'https://one.com/' + x }));
await readFits(list, fits, { grad: '2028-06', now, pause: 0, text: async (u) => { seenUrls.push(u); if (u.endsWith('b')) throw new Error('HTTP 429 slow down'); return 'Must be a current PhD student.' + pad2; } });
assert.deepEqual([seenUrls.length, Object.keys(fits)], [2, ['a']]); // a site that says "too fast" is left alone, and asked again next time
assert.equal(fits.a.no, 'PhD students only');
assert.equal((await readFits(list.slice(0, 1), fits, { grad: '2028-06', now: now + DAY, pause: 0, text: async () => '' })).todo, 0);

// ---------- the new sources ----------
const rec = (o) => ({ name: 'Safety Fellowship: Spring 2027', applicationStatus: 'Open', type: ['Fellowship'], focus: ['Technical'], location: 'Berkeley, USA', mode: 'In person', stipend: 'Stipend included', entryBar: 'High', url: 'https://s.org', applicationsClose: '2027-01-20', startDate: '2027-06-20', description: 'Research with a mentor.', timeCommitment: 'Full-time', ...o });
const ais = fromAiSafety([rec({}), rec({ name: 'Shut', applicationStatus: 'Closed' }), rec({ name: 'Policy only', focus: ['Governance'] }), rec({ name: 'A course', type: ['Course'] }), rec({ name: 'Unpaid in Lisbon', location: 'Lisbon, Portugal', stipend: 'No stipend' }), rec({ name: 'Paid in London', location: 'London, UK', entryBar: 'Mid' })], cfg, now);
assert.deepEqual(names(ais), ['Safety Fellowship: Spring 2027', 'Paid in London']); assert.equal(day(ais[0].deadline), '2027-01-20'); assert.equal(ais[0].tier, 'A');
const sprint = fromApart('<article><a href="/sprints/big-one"><h3>Big Research Hackathon</h3></a><p>Jan 15 - 17, 2027</p><p>Do research in a weekend. Read more</p></article><article><a href="/sprints/old"><h3>Old</h3></a><p>Jan 15 - 17, 2026</p></article>', now);
assert.equal(sprint.length, 1); assert.equal(sprint[0].url, 'https://apartresearch.com/sprints/big-one'); assert.ok(sprint[0].start > now);
const hn = (t) => ({ objectID: t.length, comment_text: t, created_at: '2026-12-02T00:00:00Z' });
assert.deepEqual(fromHiring([hn('Robo Labs | San Francisco | Onsite<p>We build AI agents. We are hiring interns for summer.'), hn('Old Co | London | Onsite<p>AI interns wanted'), hn('No Co | San Francisco<p>AI startup, no interns please')], cfg, now).map((o) => o.org), ['Robo Labs']);
const group = (title, where) => ({ groups: [{ content: { title: { value: title }, website: { value: 'https://w.org' }, location: { value: where } } }] });
const api = { active_venues: { groups: [{ members: ['ICLR.cc/2027/Workshop/AGENTS', 'ICLR.cc/2027/Workshop/FAR', 'ICLR.cc/2027/Workshop/OFF', 'ICLR.cc/2026/Workshop/PAST', 'Other.org/2027/Workshop/X'] }] }, 'ICLR.cc/2027/Workshop/AGENTS': group('Workshop on Agents in the Wild', 'San Francisco'), 'ICLR.cc/2027/Workshop/FAR': group('Agents Abroad', 'Rio de Janeiro'), 'ICLR.cc/2027/Workshop/OFF': group('Weather and Climate', 'San Francisco') };
const ws = await workshops(cfg, { cache: {}, now, pause: 0, page: async () => '', get: async (u) => { const id = decodeURIComponent(u.split('id=')[1]); return id.endsWith('/-/Submission') ? { invitations: [{ duedate: on('2027-02-01') }] } : api[id]; } });
assert.deepEqual(ws.map((o) => [o.kind, day(o.deadline)]), [['workshop', '2027-02-01']]); assert.match(ws[0].title, /Agents in the Wild/);
// conferences: in California, ahead of us, in a field that is close
const yml = `- title: ICLR
  description: International Conference on Learning Representations
  sub: AI
  rank:
    ccf: A
  confs:
  - year: 2026
    link: https://iclr.cc/Conferences/2026
    date: April 23-27, 2026
    place: Rio de Janeiro, Brazil
  - year: 2027
    link: https://iclr.cc/Conferences/2027
    timeline:
    - deadline: '2026-09-18 23:59:59'
    date: April 26-28, 2027
    place: San Francisco, CA, USA
- title: CVPR
  description: Vision
  sub: AI
  confs:
  - year: 2027
    link: https://cvpr.org
    date: June 22-24, 2027
    place: Seattle, WA, United States
- title: STOC
  description: Theory
  sub: CT
  confs:
  - year: 2027
    link: https://stoc.org
    date: June 6-11, 2027
    place: San Diego, California, USA
- title: SAIS
  description: USENIX Conference on Secure Agentic-AI Systems
  sub: SC
  confs:
  - year: 2027
    link: https://usenix.org/sais27
    date: June 30 - July 2, 2027
    place: Santa Clara, CA, USA
`;
assert.deepEqual(fromConferences(yml, cfg, now).map((o) => [o.title, o.city, new Date(o.start).toISOString().slice(0, 10), o.tier]), [['ICLR 2027', 'San Francisco', '2027-04-26', 'A'], ['SAIS 2027', 'Santa Clara', '2027-06-30', 'A']]);
// contests: the last day to enter counts, medicine and finance are left out
const play = (o) => ({ name: 'Build an Agent That Plays Games', url: 'https://www.kaggle.com/competitions/x?ref=mlcontests', tags: ['agents'], launched: '23 Nov 2026', 'registration-deadline': '22 Feb 2027', deadline: '1 Mar 2027', prize: '$50,000', platform: 'Kaggle', sponsor: 'Google', ...o });
const cs = fromContests([play({}), play({ name: 'Predict Cancer Risk with an LLM' }), play({ prize: '$1,000' }), play({ deadline: '1 Mar 2026', 'registration-deadline': null })], cfg, now);
assert.deepEqual(cs.map((o) => [o.title, day(o.deadline), o.prize, o.url]), [['Google: Build an Agent That Plays Games', '2027-02-22', 50_000, 'https://kaggle.com/competitions/x']]);
assert.equal(day(merge([[{ title: 'Google game agents (Kaggle)', kind: 'competition', url: 'https://www.kaggle.com/competitions/x', deadline: on('2027-03-01'), src: 'scout' }], cs], cfg, now)[0].deadline), '2027-02-22');
// his campus: summits and talks, nothing for staff
assert.deepEqual(fromMind('<h3>\n <a href="/events/all/2027/summit" hreflang="en">2027 AI Agents Summit</a>\n</h3><div><time datetime="2027-01-29T16:00:00Z">January 29, 2027</time></div><h3><a href="/events/all/2025/old">Old</a></h3><time datetime="2025-01-29T16:00:00Z">x</time>', now).map((o) => [o.title, o.url]), [['2027 AI Agents Summit', 'https://mind-machine.ucsb.edu/events/all/2027/summit']]);
const cal = (title) => ({ event: { title, localist_url: 'https://campuscalendar.ucsb.edu/event/' + title.length, first_date: '2027-01-11', event_instances: [{ event_instance: { start: '2027-01-11T16:00:00-08:00' } }], description_text: 'Talk' } });
assert.deepEqual(names(fromCampus([cal('AI in Action'), cal('AI for Teaching: Community of Practice'), cal('Macrame Workshop')], now)), ['AI in Action']);
// one event on three dates is one line
const thrice = ['2027-05-21', '2027-02-22', '2027-09-17'].map((d, i) => ({ title: 'Agentic Startup Hackathon', kind: 'hackathon', url: 'https://luma.com/abcd' + i, start: Date.parse(d + 'T17:00:00Z'), city: 'San Francisco', src: 'cerebralvalley', org: '' }));
assert.deepEqual(merge([thrice], cfg, now).map((o) => [new Date(o.start).toISOString().slice(0, 10), o.later.length]), [['2027-02-22', 2]]);
assert.equal(merge([thrice.map((o) => ({ ...o, title: 'AI Hackathon' }))], cfg, now).length, 3); // nobody's "AI hackathon" can be three different ones
assert.equal(merge([[1, 2, 3].map((n) => ({ title: `Weekend Build #${n}: Robotics`, kind: 'hackathon', url: 'https://luma.com/week' + n, start: now + n * 60 * DAY, city: 'Mountain View', src: 'luma', org: 'GI' }))], cfg, now).length, 1);
assert.equal(cleanUrl('https://www.kaggle.com/competitions/some-contest/overview?ref=x'), 'https://kaggle.com/competitions/some-contest');
assert.deepEqual(pick([{ org: 'Lab', kind: 'fellowship', score: 9 }, { org: 'Lab', kind: 'grant', score: 8 }, { org: 'Lab', kind: 'fellowship', score: 7 }, { org: 'Else', kind: 'program', score: 1 }], 3).map((o) => o.score), [9, 8, 1]);
// a list repeats what the company has taken down; the same posting on two of its sites
{
  const j = (o) => ({ id: o.u, st: 'open', rg: 'us', s: '2027', k: ['swe'], tr: 'S', fs: now, l: ['San Francisco, CA'], src: { simplify: {} }, ...o });
  const jobs = [j({ c: 'Five Rings', t: 'Summer Intern 2027 - Software Developer', u: 'https://job-boards.greenhouse.io/fiverings/jobs/5349707008', src: { gh: { o: 1, ls: now } } }),
    j({ c: 'Five Rings Capital', t: 'Software Development Intensive Program - LINK', u: 'https://job-boards.greenhouse.io/fiverings/jobs/5394515008', st: 'closed', src: { simplify: { o: 0 } } }),
    j({ c: 'Quiet Bank', t: 'Quant Developer Intern', u: 'https://careers.quiet.com/1', st: 'closed', src: { icims: { o: 1, ls: now - 7 * DAY } } }), // closed by silence only
    j({ c: 'Quiet Bank', t: 'Quant Developer Intern - Summer 2027', u: 'https://jobright.ai/jobs/info/77', src: { jobright: {} } }),
    j({ c: 'Five Rings', t: 'LINK 2027: Software Development Intensive Program', u: 'https://jobright.ai/jobs/info/6a84', src: { jobright: {} } }),
    j({ c: 'Salesforce', t: 'Summer 2027 Intern - Research, Undergrad', u: 'https://salesforce.wd12.myworkdayjobs.com/Futureforce/job/CA/Research_JR371631-1', src: { wd: {} } }),
    j({ c: 'Slack', t: 'Summer 2027 Intern - Slack Research', u: 'https://salesforce.wd12.myworkdayjobs.com/Slack/job/CA/Research_JR371631', src: { wd: {} } })];
  assert.deepEqual(internships(jobs, cfg, () => false, now).map((o) => o.org).sort(), ['Five Rings', 'Quiet Bank', 'Salesforce']);
  // a small company counts when the work is exactly his, near home, on its own board; an office abroad with "remote" does not
  const small = (o) => j({ tr: '', src: { ashby: { o: 1 } }, ...o });
  const aim = internships([small({ c: 'Tiny AI', t: 'Research Engineer Intern, Agents', u: 'https://t.com/1' }), small({ c: 'Listed Only', t: 'AI Engineer Intern', u: 'https://t.com/2', src: { linkedin: {} } }), small({ c: 'Far Away', t: 'AI Engineer Intern', u: 'https://t.com/3', l: ['Boise, ID'] }),
    small({ c: 'Off Topic', t: 'Clinical Data Intern, AI', u: 'https://t.com/4' }), j({ c: 'Berlin Co', t: 'Software Engineer Intern', u: 'https://t.com/5', l: ['Hub - Berlin', 'Remote'], rg: 'remote,intl' }), j({ c: 'Two Offices', t: 'Software Engineer Intern', u: 'https://t.com/6', l: ['Hub - Toronto', 'Hub - New York'], rg: 'us,ca' })], cfg, () => false, now);
  assert.deepEqual(aim.map((o) => [o.org, o.city]).sort(), [['Tiny AI', 'San Francisco, CA'], ['Two Offices', 'Hub - New York']]);
  // software work in his college town counts without a famous name; another school's program does not
  const local = internships([j({ c: 'Small Co', t: 'Software Intern', u: 'https://sc.com/1', tr: '', l: ['Goleta, CA, US'], fs: now - 60 * DAY }), j({ c: 'Other Co', t: 'Software Intern', u: 'https://oc.com/1', tr: '', l: ['Dallas, TX'] }), j({ c: 'Big', t: 'Software Engineer Co-op with Drexel University', u: 'https://big.com/1' })], cfg, () => false, now);
  assert.deepEqual(local.map((o) => [o.org, o.note]), [['Small Co', 'In Goleta, close to campus']]);
  assert.match(internships([j({ c: 'Silent', t: 'Software Intern', u: 'https://s.com/1', uv: now - 5 * DAY })], cfg, () => false, now)[0].note, /^Last seen open \w+ \d+, their site is not answering/);
}
console.log('opps: all checks passed');
