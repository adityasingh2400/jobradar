// Opportunity radar: node test/opps.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normName, cleanUrl, prizeOf, highSchoolOnly, deadlineOf, hostTier, pageState, announces, DAY } from '../radar/opps/lib.mjs';
import { merge, score, pick, internships, alive } from '../radar/opps/rank.mjs';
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

const job = (o) => ({ id: o.t, c: 'Acme', u: 'https://x.co/' + o.t, l: ['San Francisco, CA'], fs: now - DAY, st: 'open', rg: 'us', s: 'Summer 2027', k: ['swe'], tr: 'S', dg: '', ...o });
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
console.log('opps: all checks passed');
