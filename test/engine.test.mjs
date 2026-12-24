// Behavioral tests for the radar engine: node test/engine.test.mjs
import assert from 'node:assert/strict';
import { Engine } from '../radar/engine.mjs';
import { urlKey } from '../radar/sources/index.mjs';

const A = { id: 'gh', direct: true, canon: (u) => u.match(/gh_jid=(\d+)/) ? `gh:${u.match(/gh_jid=(\d+)/)[1]}` : null };
const D = { id: 'phenom', direct: true, canon: () => null };
const S = { id: 'simplify', direct: false, canon: () => null };
const L = { id: 'linkedin', direct: false, canon: () => null, staleDays: 21 };
const adapters = [A, D, S, L];
const canon = (u) => A.canon(u) || urlKey(u);
let now = Date.parse('2026-10-01T00:00:00Z');
const e = new Engine({ adapters, canon, config: { minStart: '2026-11' }, now: () => now });
const gi = { key: 'gh:acme', company: 'Acme' };
const job = (id, title = 'Software Engineer Intern', loc = ['San Francisco, CA']) =>
  ({ sid: `gh:${id}`, title, url: `https://boards.greenhouse.io/acme/jobs/${id}?gh_jid=${id}`, locations: loc });
const poll = (ad, inst, items, complete = true) => e.applyPoll(ad, inst, { items, complete }, now);
const tick = (m) => { now += m * 60_000; };

// 1. first poll of a board is a bootstrap: nothing is "new"
let r = poll(A, gi, [job(1), job(2, 'ML Research Intern'), job(3, 'Data Intern'), job(4, 'Infra Intern'), job(5, 'Security Intern')]);
assert.equal(r.added.length, 0);
assert.equal(e.jobs.get('gh:1').b, 1);

// 2. a posting that appears later is new
tick(2); r = poll(A, gi, [job(1), job(2, 'ML Research Intern'), job(3, 'Data Intern'), job(4, 'Infra Intern'), job(5, 'Security Intern'), job(6, 'Backend Intern')]);
assert.deepEqual(r.added, ['gh:6']);

// 3. an aggregator linking the same posting merges into one job with two sources
const si = { key: 'simplify', company: '' };
poll(S, si, [{ title: 'Backend Intern', company: 'Acme', url: 'https://acme.com/careers?gh_jid=6', intern: true, locations: ['SF'] }]);
poll(S, { key: 'simplify-first' }, []); // noop instance
assert.deepEqual(Object.keys(e.jobs.get('gh:6').src).sort(), ['gh', 'simplify']);

// 4. employer authority: board drops it, aggregator still lists it -> closed
tick(2); poll(A, gi, [job(1), job(2, 'ML Research Intern'), job(3, 'Data Intern'), job(4, 'Infra Intern'), job(5, 'Security Intern')]);
poll(S, si, [{ title: 'Backend Intern', company: 'Acme', url: 'https://acme.com/careers?gh_jid=6', intern: true }]);
assert.equal(e.status(e.jobs.get('gh:6')).st, 'closed', 'direct board is authoritative');

// 5. mass-close protection: a board that suddenly returns nothing is held for 2 polls
tick(2); r = poll(A, gi, []);
assert.equal(r.closed, 0); assert.ok(r.suspect);
tick(2); r = poll(A, gi, []);
assert.equal(r.closed, 0);
tick(2); r = poll(A, gi, []);
assert.equal(r.closed, 5, 'third identical empty poll is believed');

// 6. cross-system corroboration: same company+title from another system merges; different country doesn't
const gi2 = { key: 'gh:acme2', company: 'Acme' };
tick(2); poll(A, gi2, [job(10, 'Platform Intern', ['New York, NY'])]);
poll(D, { key: 'phenom:acme', company: 'Acme' }, [{ sid: 'phenom:acme:77', title: 'Platform Intern', url: 'https://careers.acme.com/job/77', locations: ['New York, NY'] }]);
assert.equal(e.jobs.has('phenom:acme:77'), false, 'mirror merged into the Greenhouse job');
assert.deepEqual(Object.keys(e.jobs.get('gh:10').src).sort(), ['gh', 'phenom']);
poll(D, { key: 'phenom:acme', company: 'Acme' }, [{ sid: 'phenom:acme:78', title: 'Platform Intern', url: 'https://careers.acme.com/job/78', locations: ['Toronto, ON'] }], false);
assert.equal(e.jobs.has('phenom:acme:78'), true, 'Canada posting stays separate from the US one');

// 7. LinkedIn corroboration attaches to the employer's posting; LinkedIn-only jobs stand alone
poll(L, { key: 'linkedin:x' }, [
  { title: 'Platform Intern', company: 'Acme', url: 'https://www.linkedin.com/jobs/view/111', intern: true, locations: ['New York, NY'] },
  { title: 'Autopilot Intern', company: 'Tesla', url: 'https://www.linkedin.com/jobs/view/222', intern: true, locations: ['Palo Alto, CA'] },
], false);
assert.ok(e.jobs.get('gh:10').src.linkedin, 'linkedin corroborates');
assert.ok(e.jobs.has('url:linkedin.com/jobs/view/222'), 'tesla via linkedin is kept');

// 8. a weak job upgrades when the employer posting shows up later
poll(A, { key: 'gh:tesla', company: 'Tesla' }, [{ sid: 'gh:999', title: 'Autopilot Intern', url: 'https://x.com?gh_jid=999', locations: ['Palo Alto, CA'] }]);
assert.equal(e.jobs.has('url:linkedin.com/jobs/view/222'), false);
assert.ok(e.jobs.get('gh:999').src.linkedin && e.jobs.get('gh:999').src.gh);
assert.equal(e.alias['url:linkedin.com/jobs/view/222'], 'gh:999');

// 9. reposts/reopens under an old id (Databricks reopening a 2023 Greenhouse req): the board appearance
//    time `lv` is recorded, so the UI doesn't date it by the stale first_published.
const gd = { key: 'gh:db', company: 'Databricks' };
const dbJob = (id, title, postedAt) => ({ ...job(id, title), postedAt });
const old = '2023-08-04T16:18:00Z';
tick(2); poll(A, gd, [dbJob(50, 'Software Engineering Intern (2027) - London', old)]); // bootstrap
assert.equal(e.jobs.get('gh:50').lv, undefined, 'bootstrap is never "went up now"');
tick(2); r = poll(A, gd, [dbJob(50, 'Software Engineering Intern (2027) - London', old), dbJob(51, 'Software Engineering Intern (2027)', old)]);
assert.deepEqual(r.added, ['gh:51']);
assert.equal(e.jobs.get('gh:51').lv, now, 'appeared on a continuously watched board');
assert.equal(e.jobs.get('gh:51').pa, Date.parse(old), 'the source date is still kept');
const lv51 = now;
tick(2); poll(A, gd, [dbJob(50, 'Software Engineering Intern (2027) - London', old), dbJob(51, 'Software Engineering Intern (2027)', old)]);
assert.equal(e.jobs.get('gh:51').lv, lv51, 'staying listed keeps the appearance time');
// a flaky drop-out for a few minutes is not a reopen
tick(2); poll(A, gd, [dbJob(51, 'Software Engineering Intern (2027)', old)]);
tick(2); poll(A, gd, [dbJob(50, 'Software Engineering Intern (2027) - London', old), dbJob(51, 'Software Engineering Intern (2027)', old)]);
assert.equal(e.jobs.get('gh:50').lv, undefined, 'short flap');
// gone for a day, then back: reopened, and reported as new
tick(2); poll(A, gd, [dbJob(51, 'Software Engineering Intern (2027)', old)]);
tick(25 * 60); poll(A, gd, [dbJob(51, 'Software Engineering Intern (2027)', old)]);
tick(2); r = poll(A, gd, [dbJob(50, 'Software Engineering Intern (2027) - London', old), dbJob(51, 'Software Engineering Intern (2027)', old)]);
assert.equal(e.jobs.get('gh:50').lv, now, 'reopened after a day');
assert.deepEqual(r.added, ['gh:50']);
// a board the radar couldn't reach for hours can't time what appeared meanwhile
tick(5 * 60); poll(A, gd, [dbJob(50, 'Software Engineering Intern (2027) - London', old), dbJob(51, 'Software Engineering Intern (2027)', old), dbJob(52, 'ML Intern', old)]);
assert.equal(e.jobs.get('gh:52').lv, undefined, 'gap in coverage');
// partial (relevance-ranked) listings resurface old postings: never trusted for appearance time
const pi = { key: 'phenom:db', company: 'Databricks' };
tick(2); poll(D, pi, [{ sid: 'phenom:db:1', title: 'Data Intern', url: 'https://x.com/1', locations: ['SF'] }], false);
tick(2); poll(D, pi, [{ sid: 'phenom:db:1', title: 'Data Intern', url: 'https://x.com/1', locations: ['SF'] }, { sid: 'phenom:db:2', title: 'Infra Intern', url: 'https://x.com/2', locations: ['SF'] }], false);
assert.equal(e.jobs.get('phenom:db:2').lv, undefined, 'incomplete poll');

// 10. serialization round-trip
const files = e.serialize({ runner: 'test' });
const e2 = new Engine({ adapters, canon, config: { minStart: '2026-11' }, now: () => now });
e2.load(JSON.parse(files['jobs.json']), JSON.parse(files['health.json']), JSON.parse(files['instances.json']));
assert.equal(e2.jobs.size, e.jobs.size);

// 11. a board that empties and then only answers 304 "unchanged" still confirms its closures
//     (Akuna's second board, 2026-12: emptied on 12-09, held as suspect, then 304 forever with 5 jobs stuck open)
const ak = { key: 'gh:akuna', company: 'Akuna' };
const akJobs = Array.from({ length: 12 }, (_, i) => job(70 + i, `Quant Intern ${i}`));
tick(2); poll(A, ak, akJobs);
tick(2); r = poll(A, ak, [akJobs[11]]); // eleven gone at once, one still listed: held
assert.equal(r.closed, 0); assert.ok(r.suspect);
const notModified = (eng) => eng.applyPoll(A, ak, { notModified: true, etag: 'W/"same"' }, now);
tick(2); r = notModified(e);
assert.equal(r.closed, 0, 'second identical answer, as a 304, is still held');
// survives a reload, as on the real runner between publishes
const f2 = e.serialize({ runner: 'test' });
const e3 = new Engine({ adapters, canon, config: { minStart: '2026-11' }, now: () => now });
e3.load(JSON.parse(f2['jobs.json']), JSON.parse(f2['health.json']), JSON.parse(f2['instances.json']));
tick(2); r = notModified(e3);
assert.equal(r.closed, 11, 'third identical answer, as a 304, is believed');
assert.equal(e3.status(e3.jobs.get('gh:70')).st, 'closed');
assert.equal(e3.status(e3.jobs.get('gh:81')).st, 'open', 'the posting the board still lists stays open');
assert.equal(e3.inst['gh:akuna'].suspect, undefined, 'alert clears');
tick(2); r = notModified(e3);
assert.equal(r.closed, 0, 'plain 304s with nothing held change nothing');

// 11b. a site that cannot be read says nothing about its postings: they stay, marked, and are not called closed
{
  let t = Date.parse('2026-12-01T00:00:00Z');
  const D1 = 86_400_000, start = t, en = new Engine({ adapters, canon, config: { minStart: '2026-11' }, now: () => t });
  const bd = { key: 'gh:quiet', company: 'Quiet' }, ls = { key: 'simplify', company: '' };
  const fail = (status) => en.applyPoll(A, bd, { error: Object.assign(new Error('HTTP ' + status), { status }) }, t);
  const listed = (ids) => en.applyPoll(S, ls, { items: ids.map((id) => ({ title: `Software Intern ${id}`, company: 'Quiet', url: `https://quiet.com/?gh_jid=${id}`, intern: true, locations: ['SF'] })), complete: true }, t);
  en.applyPoll(A, bd, { items: [901, 902, 903].map((id) => job(id, `Software Intern ${id}`)), complete: true }, t);
  listed([902]);
  t += D1; fail(429); listed([902]);
  assert.deepEqual(en.status(en.jobs.get('gh:901')), { st: 'open' }, 'one bad day is nothing');
  t += 4 * D1; fail(429); listed([]); // the list drops 902 while the site is silent
  assert.deepEqual(en.status(en.jobs.get('gh:901')), { st: 'open', uv: start });
  assert.equal(en.status(en.jobs.get('gh:902')).st, 'closed', 'a list dropped it after the site was last read');
  assert.equal(JSON.parse(en.serialize({ runner: 'test' })['jobs.json']).find((j) => j.id === 'gh:901').uv, start);
  fail(404); assert.equal(en.status(en.jobs.get('gh:901')).st, 'closed', 'a board that no longer exists takes its postings along');
  fail(503); t = start + 20 * D1; assert.equal(en.status(en.jobs.get('gh:903')).st, 'open');
  t = start + 22 * D1; assert.equal(en.status(en.jobs.get('gh:903')).st, 'closed', 'three weeks of silence are enough');
  // the same for a site we search (Workday): not found in a search counts only when the search was answered
  const se = { key: 'phenom:hush', company: 'Hush' }, hit = (n) => ({ sid: 'phenom:hush:' + n, title: `Software Intern ${n}`, url: 'https://hush.com/' + n, locations: ['SF'] });
  const find = (...n) => en.applyPoll(D, se, { items: n.map(hit), complete: false }, t), deny = () => en.applyPoll(D, se, { error: Object.assign(new Error('HTTP 429'), { status: 429 }) }, t);
  t = start; find(1, 2); t += D1; find(1); t += 4 * D1; deny();
  assert.deepEqual(en.status(en.jobs.get('phenom:hush:1')), { st: 'open', uv: start + D1 }); assert.deepEqual(en.status(en.jobs.get('phenom:hush:2')), { st: 'open', uv: start });
  find(1); assert.equal(en.status(en.jobs.get('phenom:hush:2')).st, 'closed', 'searched again after days, and not there');
  t = start + 6 * D1; en.applyPoll(A, bd, { items: [job(901, 'Software Intern 901')], complete: true }, t); // it answers again
  assert.deepEqual(en.status(en.jobs.get('gh:901')), { st: 'open' }); assert.equal(en.status(en.jobs.get('gh:903')).st, 'closed');
}

// 12. programs nobody calls internships are kept, as their own area; a rank called Fellow is not
{
  const e2 = new Engine({ adapters, canon, config: { minStart: '2026-11' }, now: () => now });
  const at = { sid: '', locations: ['San Francisco, CA'] };
  e2.applyPoll(A, { key: 'gh:lab', company: 'Some Lab' }, { complete: true, items: [
    { ...at, sid: 'gh:901', title: 'Fellows Program, ML Systems & Reinforcement Learning', url: 'https://x.co/?gh_jid=901' },
    { ...at, sid: 'gh:902', title: 'AI Residency', url: 'https://x.co/?gh_jid=902' },
    { ...at, sid: 'gh:903', title: 'Distinguished Engineer / Technical Fellow', url: 'https://x.co/?gh_jid=903' },
    { ...at, sid: 'gh:904', title: 'Campus Fellowship', url: 'https://x.co/?gh_jid=904' },
    { ...at, sid: 'gh:905', title: 'Research Fellow - Neurology', company: 'Mayo Clinic', url: 'https://x.co/?gh_jid=905' },
  ] }, now);
  assert.deepEqual([...e2.jobs.keys()].sort(), ['gh:901', 'gh:902']);
  assert.ok(e2.jobs.get('gh:902').k.includes('prog'));
  const saved = e2.serialize({ runner: 'test' });
  const e3 = new Engine({ adapters, canon, config: { minStart: '2026-11' }, now: () => now });
  e3.load(JSON.parse(saved['jobs.json']), JSON.parse(saved['health.json']), JSON.parse(saved['instances.json']));
  assert.equal(e3.jobs.size, 2, 'they survive a reload');
}

// 13. a site that turns a request away is paused at once: one request, no retries, and the next ones are not even sent
{
  const { createServer } = await import('node:http'), http = await import('../radar/lib/http.mjs');
  let asked = 0, open = false;
  const srv = createServer((q, s) => { asked++; if (open) { s.setHeader('content-type', 'application/json'); s.end('{"ok":1}'); } else { s.statusCode = 429; s.end('<html><script>window._cf_chl_opt = {}</script>Enable JavaScript and cookies to continue</html>'); } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const host = `127.0.0.1:${srv.address().port}`, url = `http://${host}/jobs`, MINUTE = 60_000;
  await assert.rejects(http.json(url), (x) => x.status === 'refused');
  await assert.rejects(http.json(url), (x) => x.status === 'refused');
  assert.equal(asked, 1, 'asked once, then it is left alone');
  const wait = http.restingUntil(host) - Date.now();
  assert.ok(wait > 0.5 * MINUTE && wait <= MINUTE, 'a minute the first time: it was too fast, not unwelcome');
  // a restart, or the next run on GitHub, still knows
  const e4 = new Engine({ adapters, canon, config: { minStart: '2026-11' }, now: () => now });
  e4.rest = { ...e4.rest, mac: http.restState() };
  const saved = JSON.parse(e4.serialize({ runner: 'mac' })['health.json']);
  http.resetPacing(); open = true;
  http.loadRest(saved.rest.actions); http.loadRest(saved.rest.mac);
  await assert.rejects(http.json(url), (x) => x.status === 'refused');
  assert.equal(asked, 1, 'not asked again before the pause is over');
  // every refusal in a row makes the pause longer, and the gap between requests wider
  http.resetPacing(); http.loadRest({ [host]: { n: 5, at: 1, until: 1, ok: 0, gap: 2000 } }); open = false;
  await assert.rejects(http.json(url), (x) => x.status === 'refused');
  assert.ok(http.restingUntil(host) > Date.now() + 170 * MINUTE);
  assert.equal(http.leastGap(host), 3000);
  // an answer ends the pauses, and narrows the gap a little; a pause saved by an older version counts only as long as today's would
  http.resetPacing(); http.loadRest({ [host]: { n: 1, at: Date.now() - 2 * MINUTE, until: Date.now() + 600 * MINUTE, ok: 0, gap: 100 } }); open = true;
  assert.equal((await http.json(url)).ok, 1);
  assert.equal(http.restingUntil(host), 0); assert.ok(http.leastGap(host) < 100 && http.leastGap(host) > 90);
  // a steady gap holds between requests that follow each other, not only between those that wait together
  http.resetPacing(); http.setSteadyGap(host, 60);
  const t0 = Date.now(); for (let i = 0; i < 5; i++) await http.json(url);
  assert.ok(Date.now() - t0 >= 230, `five requests took ${Date.now() - t0} ms`);
  assert.ok(http.turnAt(host) > Date.now() && http.turnAt(host) <= Date.now() + 60);
  http.setSteadyGap(host, 0); http.resetPacing();
  srv.close();
}

// 13b. Workday: a look is one request for the sitemap; the search is asked only when something is new, or now and then
{
  const { default: wd, titleFrom, placeFrom } = await import('../radar/sources/ats/workday.mjs');
  const site = 'https://acme.wd1.myworkdayjobs.com/Careers', link = (n, t = `Software-Engineer-Intern---Summer-2027-${n}`) => `${site}/job/Santa-Clara-CA/${t}_JR${n}`;
  assert.equal(titleFrom(`${site}/job/Austin-TX/XMLNAME-2027-Software-Intern--AI-ML-_R123-1`), '2027 Software Intern AI ML');
  assert.equal(titleFrom(`${site}/job/Austin-TX/Developer-Intern_REQ_100/apply`), 'Developer Intern');
  assert.equal(titleFrom(`${site}/job/Data-Engineering-Co-Op_R9`), 'Data Engineering Co-op');
  assert.equal(placeFrom(link(1)), 'Santa Clara, CA'); assert.equal(placeFrom(`${site}/job/Data-Intern_R9`), '');
  let t = Date.parse('2026-12-24T00:00:00Z');
  const en = new Engine({ adapters: [wd], canon: (x) => wd.canon(x), config: { minStart: '2026-11' }, now: () => t });
  const inst = { key: 'wd:acme:careers', host: 'acme.wd1.myworkdayjobs.com', tenant: 'acme', site: 'Careers', style: 'jobs', company: 'Acme' };
  let list = [], found = [], asked = [], deny = false;
  const no = () => { throw Object.assign(new Error('HTTP refused'), { status: 'refused' }); };
  const http = {
    text: async (x) => { asked.push('map'); assert.equal(x, `${site}/siteMap.xml`); return `<urlset>${list.map((l) => `<url><loc>${l}</loc></url>`).join('')}</urlset>`; },
    json: async (x, o) => {
      if (deny) no();
      if (o.method === 'POST') { asked.push(o.body.searchText); return { jobPostings: o.body.searchText === 'intern' ? found.map((n) => ({ title: `Software Engineer Intern - Summer 2027 (${n})`, externalPath: link(n).slice(site.length), locationsText: 'Santa Clara, CA', postedOn: 'Posted Today' })) : [] }; }
      asked.push('page'); return { jobPostingInfo: { title: `Exact title: Software Intern ${x.split('_JR')[1]}`, location: 'Austin, TX', additionalLocations: ['Remote'], startDate: '2026-12-01' } };
    },
  };
  const look = async () => { asked = []; inst.mark = en.inst[inst.key]?.mk; const r = await wd.poll(inst, { http, isInternTitle: (x) => /\bintern\b|co-?op/i.test(x), known: (s, id) => en.known(s, id), wants: (a, c) => Boolean(en.wants(a, c)) }); const out = en.applyPoll(wd, inst, r, t); t += 3_600_000; return { ...r, ...out, asked: asked.join(' ') }; };
  const st = (n) => { const j = en.jobs.get(`wd:acme:jr${n}`); return j && en.status(j).st; };
  const staff = Array.from({ length: 20 }, (_, i) => `${site}/job/Austin-TX/Account-Manager_JR9${i}`);

  list = [...staff, link(1), link(2), `${site}/job/Austin-TX/Marketing-Intern_JR3`]; found = [1];
  let r = await look();
  assert.equal(r.asked, 'map intern page', 'the search explains one, the page of the other explains the second; the marketing one is not wanted');
  assert.equal(r.complete, true);
  assert.equal(en.jobs.get('wd:acme:jr1').t, 'Software Engineer Intern - Summer 2027 (1)');
  assert.deepEqual([en.jobs.get('wd:acme:jr2').t, en.jobs.get('wd:acme:jr2').l], ['Exact title: Software Intern 2', ['Austin, TX', 'Remote']]);
  assert.equal(new Date(en.jobs.get('wd:acme:jr2').pa).toISOString().slice(0, 10), '2026-12-01');
  r = await look(); assert.equal(r.asked, 'map', 'nothing new: one request'); assert.equal(st(1), 'open');
  assert.equal(en.jobs.get('wd:acme:jr1').t, 'Software Engineer Intern - Summer 2027 (1)', 'the exact title stays');
  // gone from a sitemap that holds the whole site: closed at once
  list = [...staff, link(2)]; r = await look(); assert.equal(r.closed, 1); assert.equal(st(1), 'closed'); assert.equal(st(2), 'open');
  // a new one while the search is refused: what the link says is enough for now
  list = [...staff, link(2), link(4)]; deny = true; r = await look(); assert.equal(r.added.length, 1);
  assert.deepEqual([en.jobs.get('wd:acme:jr4').t, en.jobs.get('wd:acme:jr4').l], ['Software Engineer Intern - Summer 2027 4', ['Santa Clara, CA']]);
  // exactly a hundred: the sitemap may have stopped there, so what is missing is not closed, and the search looks for older ones
  deny = false; found = [7]; list = Array.from({ length: 100 }, (_, i) => `${site}/job/Austin-TX/Account-Manager_JR8${i}`);
  r = await look(); assert.equal(r.complete, false); assert.equal(r.closed, 0); assert.equal(st(2), 'open'); assert.equal(en.jobs.get('wd:acme:jr2').src.wd.c, 0, 'from now on it has to be seen again');
  t += 30 * 3_600_000; en.inst[inst.key].mk = Date.now() - 41 * 3_600_000; r = await look(); assert.equal(r.asked, 'map intern co-op'); assert.equal(st(7), 'open');
  t += 45 * 3_600_000; await look(); assert.equal(st(2), 'closed', 'three days without a sign of it'); assert.equal(st(7), 'open');
  // a site without a sitemap is searched as before; a refused one is an error, not an empty site
  http.text = async () => { throw Object.assign(new Error('HTTP 404'), { status: 404 }); }; r = await look(); assert.match(r.asked, /intern co-op/); assert.equal(r.complete, false);
  http.text = async () => no(); await assert.rejects(wd.poll(inst, { http, isInternTitle: () => true }));
}

// 14. a career site on Radancy: title, place and date come out of one list entry
{
  const { default: rad, rows } = await import('../radar/sources/platforms/radancy.mjs'), http = await import('../radar/lib/http.mjs');
  const [r] = rows('<li><a href="/job/san-francisco/2027-summer-internship-program-aladdin/45831/97150826672" data-job-id="97150826672"><h2>2027 Summer Internship Program &amp; Aladdin</h2><span class="job-location">San Francisco, CA</span><span class="job-date-posted">06/30/2026</span></a></li>', http);
  assert.deepEqual([r.title, r.place, r.postedAt], ['2027 Summer Internship Program & Aladdin', 'San Francisco, CA', '2026-06-30T00:00:00Z']);
  // two more ways these sites write an entry: place after the link, and a title that is not a heading
  const more = rows('<li><a class="t" href="/job/austin/x/33099/103218662960">Intern, System IP</a> <span class="intro">Join us</span> <span class="location">Austin, Texas</span></li><li><a href="/job/rochester/y/33647/104345517392"> <span class="job-title">Data Intern</span> <span class="job-location">Rochester, Minnesota</span> </a></li>', http);
  assert.deepEqual(more.map((x) => [x.title, x.place]), [['Intern, System IP', 'Austin, Texas'], ['Data Intern', 'Rochester, Minnesota']]);
  assert.equal(rad.canon('https://careers.blackrock.com/job/san-francisco/x/45831/97150826672'), 'rad:careers.blackrock.com:97150826672');
  assert.equal(rad.canon('https://example.com/job/x/y/1/97150826672'), null);
  // a site that counts more postings than it lists: every page it names is the whole list, an empty one is not
  const entry = (n) => `<a href="/job/austin/intern-${n}/33099/10321866${1000 + n}"><h2>Intern ${n}</h2></a>`, look = (perPage) => rad.poll({ host: 'careers.arm.com' }, { isInternTitle: () => true, http: { ...http, json: async (u) => {
    const page = Number(u.match(/CurrentPage=(\d+)/)[1]), list = perPage[page - 1] || [];
    return { results: `<section data-total-results="9" data-total-pages="2">${list.map(entry).join('')}</section>` };
  } } });
  let l = await look([[1, 2, 3], [4, 5]]); assert.deepEqual([l.items.length, l.complete], [5, true]);
  l = await look([[1, 2, 3], []]); assert.deepEqual([l.items.length, l.complete], [3, false]);
}

// 14b. IBM comes from its own search service: two pages, only internships by title, place and day
{
  const { pollIbm, default: av } = await import('../radar/sources/platforms/avature.mjs'), http = await import('../radar/lib/http.mjs'), asked = [];
  const hit = (n, title, city) => ({ _source: { title, url: `https://careers.ibm.com/careers/JobDetail?jobId=${n}`, dcdate: '2026-12-23', field_keyword_05: 'United States', field_keyword_19: city } });
  const all = [...Array(100)].map((_, i) => hit(1000 + i, i % 2 ? 'Data Engineer' : 'Software Developer Intern 2027', i ? 'Austin, US' : 'Casablanca, MA')).concat(hit(5000, 'Research Intern 2027', 'Multiple Cities'));
  const r = await pollIbm({ isInternTitle: (x) => /intern\b/i.test(x), http: { ...http, json: async (u, o) => { asked.push(o.body.from); return { hits: { total: { value: 101 }, hits: all.slice(o.body.from, o.body.from + o.body.size) } }; } } });
  assert.deepEqual([asked, r.complete, r.items.length], [[0, 100], true, 51]);
  assert.deepEqual([r.items[0].sid, r.items[0].locations, r.items[0].postedAt, r.items[50].locations], ['avature:ibmglobal:1000', ['Casablanca, United States'], '2026-12-23T00:00:00Z', ['United States']]); // the test's country, never the letters MA
  assert.equal(av.canon(r.items[0].url), r.items[0].sid);
  await assert.rejects(pollIbm({ isInternTitle: () => true, http: { ...http, json: async () => ({}) } }));
}

// 15. a company that joins the list of good ones counts at once, also for postings that are already known
{
  const jobs = JSON.parse(files['jobs.json']).map((j, i) => ({ ...j, tr: '', ...(i ? {} : { c: 'Kaon' }) })), en = new Engine({ adapters, canon, config: { minStart: '2026-11' }, now: () => now });
  en.load(jobs, JSON.parse(files['health.json']), JSON.parse(files['instances.json']));
  assert.equal(en.jobs.get(jobs[0].id).tr, 'A');
  // a list wrote the name with an HTML code in it
  en.load([{ ...jobs[0], c: 'General Intuition &amp; Medal' }], {}, {});
  assert.deepEqual([en.jobs.get(jobs[0].id).c, en.jobs.get(jobs[0].id).tr], ['General Intuition & Medal', 'A']);
}

console.log(`engine tests passed (${e.jobs.size} jobs)`);
