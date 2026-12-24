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

// 13. a site that shows programs a security check is left alone: one request, no retries, and the rest are not even sent
{
  const { createServer } = await import('node:http'), http = await import('../radar/lib/http.mjs');
  let asked = 0, open = false;
  const srv = createServer((q, s) => { asked++; if (open) { s.setHeader('content-type', 'application/json'); s.end('{"ok":1}'); } else { s.statusCode = 429; s.end('<html><script>window._cf_chl_opt = {}</script>Enable JavaScript and cookies to continue</html>'); } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const host = `127.0.0.1:${srv.address().port}`, url = `http://${host}/jobs`;
  await assert.rejects(http.json(url), (x) => x.status === 'refused');
  await assert.rejects(http.json(url), (x) => x.status === 'refused');
  assert.equal(asked, 1, 'asked once, then it rests');
  assert.ok(http.restingUntil(host) > Date.now() + 30 * 60_000);
  // a restart, or the next run on GitHub, still knows
  const e4 = new Engine({ adapters, canon, config: { minStart: '2026-11' }, now: () => now });
  e4.rest = { ...e4.rest, mac: http.restState() };
  const saved = JSON.parse(e4.serialize({ runner: 'mac' })['health.json']);
  http.resetPacing(); open = true;
  http.loadRest(saved.rest.actions); http.loadRest(saved.rest.mac);
  await assert.rejects(http.json(url), (x) => x.status === 'refused');
  assert.equal(asked, 1, 'not asked again before its rest is over');
  http.resetPacing();
  assert.equal((await http.json(url)).ok, 1);
  assert.equal(http.restingUntil(host), 0);
  // turned away again soon after it answered: a longer rest, and more time between requests from then on
  http.resetPacing(); http.loadRest({ [host]: { n: 1, at: 1, until: 1, ok: 0, gap: 0 } });
  await http.json(url); open = false;
  await assert.rejects(http.json(url), (x) => x.status === 'refused');
  assert.ok(http.restingUntil(host) > Date.now() + 5 * 3_600_000);
  assert.ok(http.restState()[host].gap >= 2000);
  // a steady gap holds between requests that follow each other, not only between those that wait together
  http.resetPacing(); http.setSteadyGap(host, 60); open = true;
  const t0 = Date.now(); for (let i = 0; i < 5; i++) await http.json(url);
  assert.ok(Date.now() - t0 >= 230, `five requests took ${Date.now() - t0} ms`);
  http.setSteadyGap(host, 0); http.resetPacing();
  srv.close();
}

// 14. a career site on Radancy: title, place and date come out of one list entry
{
  const { default: rad, rows } = await import('../radar/sources/platforms/radancy.mjs'), http = await import('../radar/lib/http.mjs');
  const [r] = rows('<li><a href="/job/san-francisco/2027-summer-internship-program-aladdin/45831/97150826672" data-job-id="97150826672"><h2>2027 Summer Internship Program &amp; Aladdin</h2><span class="job-location">San Francisco, CA</span><span class="job-date-posted">06/30/2026</span></a></li>', http);
  assert.deepEqual([r.title, r.place, r.postedAt], ['2027 Summer Internship Program & Aladdin', 'San Francisco, CA', '2026-06-30T00:00:00Z']);
  assert.equal(rad.canon('https://careers.blackrock.com/job/san-francisco/x/45831/97150826672'), 'rad:careers.blackrock.com:97150826672');
  assert.equal(rad.canon('https://example.com/job/x/y/1/97150826672'), null);
}

// 15. a company that joins the list of good ones counts at once, also for postings that are already known
{
  const jobs = JSON.parse(files['jobs.json']).map((j, i) => ({ ...j, tr: '', ...(i ? {} : { c: 'Kaon' }) })), en = new Engine({ adapters, canon, config: { minStart: '2026-11' }, now: () => now });
  en.load(jobs, JSON.parse(files['health.json']), JSON.parse(files['instances.json']));
  assert.equal(en.jobs.get(jobs[0].id).tr, 'A');
}

console.log(`engine tests passed (${e.jobs.size} jobs)`);
