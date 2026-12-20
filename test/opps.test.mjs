// Opportunity radar: node test/opps.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normName, cleanUrl, prizeOf, highSchoolOnly, deadlineOf, hostTier, DAY } from '../radar/opps/lib.mjs';
import { merge, score, pick, internships, alive } from '../radar/opps/rank.mjs';
import { check } from '../radar/opps/scout.mjs';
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

const ev = (o) => ({ kind: 'hackathon', org: '', url: 'https://luma.com/' + o.title.replace(/\W/g, ''), start: on('2027-01-29'), city: 'San Francisco, CA', mode: 'in person', prize: 0, src: 'luma', hosts: [], ...o });
const m = merge([[ev({ title: 'LA Hacks 2027', src: 'scout', deadline: on('2027-02-20'), start: on('2027-04-16'), url: 'https://apply.lahacks.com' })], [ev({ title: 'LA Hacks 27', src: 'mlh', start: on('2027-04-16'), url: 'https://lahacks.com' })]], cfg, now);
assert.equal(m.length, 1); assert.equal(m[0].deadline, on('2027-02-20')); assert.deepEqual(m[0].srcs, ['scout', 'mlh']); assert.equal(m[0].watch.n, 'LA Hacks');
assert.equal(merge([[ev({ title: 'Old', start: on('2026-12-01') }), ev({ title: 'Late', deadline: on('2026-12-19') }), ev({ title: 'Full', closed: true }), ev({ title: 'Teens', hs: true })]], cfg, now).length, 0);
assert.equal(alive({ rolling: true }, now), true);

const S = (o) => { const [x] = merge([[ev(o)]], cfg, now); return score(x, cfg, now); };
assert.ok(S({ title: 'OpenAI Codex Hackathon' }) > S({ title: 'Community Hackathon' }) + 30);
assert.ok(S({ title: 'Claude Hackathon' }) > S({ title: 'Claude Hackathon Dallas', city: 'Dallas, TX' }) + 30);
assert.ok(S({ title: 'Community Hackathon', deadline: now + 2 * DAY }) > S({ title: 'Community Hackathon', deadline: now + 50 * DAY }));

const job = (o) => ({ id: o.t, c: 'Acme', u: 'https://x.co/' + o.t, l: ['San Francisco, CA'], fs: now - DAY, st: 'open', rg: 'us', s: 'Summer 2027', k: ['swe'], tr: 'S', dg: '', ...o });
const jobs = [job({ t: 'Software Engineer Intern' }), job({ t: 'Software Engineer Intern PhD', dg: 'phd' }), job({ t: 'Product Manager Intern' }), job({ t: 'Done Software Intern' }), job({ t: 'Closed Software Intern', st: 'closed' }), job({ t: 'Software Intern Toronto', l: ['Toronto, ON, Canada'] })];
assert.deepEqual(internships(jobs, cfg, (j) => j.id.startsWith('Done'), now).map((j) => j.title), ['Software Engineer Intern']);

const many = [...Array(9)].map((_, i) => ({ kind: 'internship', org: 'C' + i, title: 't' + i, score: 99 - i })).concat([{ kind: 'hackathon', title: 'h1', score: 50 }, { kind: 'fellowship', title: 'f1', score: 45 }]);
assert.deepEqual(pick(many, 4).map((o) => o.kind), ['internship', 'internship', 'hackathon', 'fellowship']);

const f = (o) => ({ title: 'X', kind: 'fellowship', org: 'Y', url: 'https://y.com/a', deadline: '2027-01-31', start: null, evidence: 'Apply by January 31', tier: 'A', status: 'open', ...o });
const c = await check([f({}), f({ title: 'past', deadline: '2026-12-01' }), f({ title: 'guess', evidence: '' }), f({ title: 'dateless', deadline: null }), f({ title: 'closed', status: 'closed' }), f({ title: 'js', url: 'javascript:1' })], { now, head: async () => true });
assert.deepEqual(c.keep.map((x) => x.title), ['X']); assert.equal(c.dropped.length, 5);
console.log('opps: all checks passed');
