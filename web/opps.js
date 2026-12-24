// The Opportunities page: every open door on one line of time. A branch leaves the line on the day its door closes (or
// the event takes place). The thicker the branch and the bigger the title, the further it leads. Dots run along a branch
// that opened in the last three days. A dashed branch is not open yet: that is about when it opened last time.
// Reads opps.json from the public `opps` branch; what he applied to or waved off lives in the tracker (app.js).

const DAY = 86_400_000;
const GROUPS = {
  research: ['fellowships and research programs', ['fellowship', 'residency', 'program', 'internship']],
  hack: ['hackathons', ['hackathon']],
  work: ['workshops and events', ['workshop', 'event']],
  contest: ['contests', ['competition']],
  grant: ['grants', ['grant']],
};
const groupOf = (kind) => Object.keys(GROUPS).find((g) => GROUPS[g][1].includes(kind)) || 'research';
const TYPE = { fellowship: 'Program', residency: 'Program', program: 'Program', hackathon: 'Hackathon', competition: 'Contest', workshop: 'Workshop', event: 'Event', grant: 'Grant', internship: 'Internship' };
/** Where a thing was read, in words. */
const FOUND = { radar: 'the company’s own job board', luma: 'Luma', lumacal: 'an organizer’s Luma calendar', cerebralvalley: 'Cerebral Valley', devpost: 'Devpost', mlh: 'MLH', openreview: 'OpenReview', aisafety: 'aisafety.com', apart: 'Apart Research’s own list', scout: 'a web search', conf: 'the conference’s own dates', reu: 'the National Science Foundation’s list', campus: 'a UCSB calendar', lfx: 'the Linux Foundation’s mentorship list', kaggle: 'Kaggle', hn: 'Hacker News', x: 'X', mail: 'your mail' };
const foundOn = (srcs = []) => {
  const l = srcs.filter((s) => FOUND[s]).map((s) => FOUND[s]), own = srcs.includes('watch');
  const all = l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}` : l[0] || '';
  return own ? `The radar reads its own page itself${all ? `, and also saw it on ${all}` : ''}.` : all ? `Found on ${all}.` : '';
};
const NUM = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const count = (n) => NUM[n] || String(n);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const iso = (t) => new Date(t).toISOString().slice(0, 10);
const noon = (day) => Date.parse(`${day}T12:00:00`);
const dayText = (day, o = { month: 'short', day: 'numeric' }) => new Date(noon(day)).toLocaleDateString('en-US', o);
const sinceText = (t) => dayText(iso(t), { month: 'short', day: 'numeric', ...(Date.now() - t > 300 * DAY ? { year: 'numeric' } : {}) });
const today = () => iso(Date.now() - new Date().getTimezoneOffset() * 60_000);
const until = (day) => Math.round((noon(day) - noon(today())) / DAY);
const inDays = (day) => { const d = until(day); return d <= 0 ? 'today' : d === 1 ? 'tomorrow' : d < 60 ? `in ${d} days` : `in ${Math.round(d / 30)} months`; };

/** Where on the line a thing hangs: the day it closes, else the day it takes place, else now. */
export function momentOf(o) {
  if (o.about) return { day: iso(o.about), verb: 'opens' };
  if (o.deadline) return { day: iso(o.deadline - DAY / 2), verb: 'closes' };
  if (o.start > Date.now() && !o.rolling) return { day: iso(o.start), verb: ['hackathon', 'event', 'workshop'].includes(o.kind) ? 'happens' : 'starts' };
  return { day: 'now', verb: '' };
}
const plain = (t) => t.replace(/\s*\((?:[^)]*workshop|summer|spring|fall|winter)[^)]*\)/i, '').replace(/,?\s*\b(?:(?:summer|spring|fall|winter)\s+)?20\d\d\b/gi, '').replace(/\s+/g, ' ').trim();

export function opportunities(app) {
  const { $, esc, safeUrl, LS, S } = app;
  let data = null, error = '', at = 0, watcher = null, raf = 0;
  const st = { off: LS.get('radar.opps.off', []), all: false, told: new Set(), dealt: false, drawn: new Set(), html: '' };

  async function load(force) {
    if (!force && Date.now() - at < (data ? 5 * 60_000 : 30_000)) return;
    at = Date.now();
    try {
      const r = await fetch(app.LOCAL ? `./data/opps.json?t=${at}` : `${app.RAW}/refs/heads/opps/opps.json`, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      data = await r.json(); error = '';
    } catch (e) { error = e.message; }
    app.changed();
  }

  const dealt = (o) => S.tracker.dismissed[o.id] || (app.trackItem(o.id) && app.trackItem(o.id).status !== 'To Apply');
  /** Ordinary internships have their own page; the ones watched by hand (Redwood, SpaceX, Neuralink) belong here too. */
  const items = () => (data?.items || []).filter((o) => o.kind !== 'internship' || o.srcs?.includes('watch'));
  const said = (o) => !S.q || `${o.title} ${o.name || ''} ${o.org} ${o.city} ${o.why} ${o.say || ''} ${o.kind}`.toLowerCase().includes(S.q);
  const fresh = (o) => o.opened > Date.now() - 3 * DAY;

  function headline(list) {
    const pull = (o) => o.score - (o.deadline - Date.now()) / DAY / 3, best = list.filter((o) => o.deadline && o.score >= 80).sort((a, b) => pull(b) - pull(a))[0];
    const month = list.filter((o) => o.deadline && o !== best && o.deadline - Date.now() < 31 * DAY && o.score >= 55).length, open = list.filter((o) => momentOf(o).day === 'now' && o.score >= 55).length;
    if (!best) return `${cap(count(list.length))} doors are open.`;
    return `${esc(plain(best.title))} closes ${inDays(momentOf(best).day)}. ${cap(count(month))} more worth your time close within a month, and ${count(open)} have no closing date, so early is better there.`;
  }

  /** How much of its window is left: only drawn when both ends are known. */
  function wick(o) {
    if (!o.deadline || !o.opened || o.opened > o.deadline) return '';
    const left = Math.max(0, until(momentOf(o).day)), all = Math.max(1, left + Math.round((noon(today()) - o.opened) / DAY));
    if (all > 200 || left > all) return '';
    return `<div class="wick" style="--all:${Math.min(280, 70 + all * 2.2)}px;--left:${(left / all).toFixed(3)}"><i></i><span>${left} of ${all} days left</span></div>`;
  }

  function door(o) {
    const { verb } = momentOf(o), soon = !!o.about, big = !soon && o.score >= 82, mid = !big && (soon || o.score >= 62), title = soon ? o.name : plain(o.title);
    const inTitle = (s) => s && title.toLowerCase().includes(s.toLowerCase().split(/[ ,(]/)[0]);
    const facts = [soon ? 'Likely to open around now, going by last time' : o.why, verb === 'happens' ? (o.kind === 'hackathon' ? 'no closing date given' : '') : verb === 'starts' ? 'starts this day' : '',
      o.start && verb === 'closes' && o.start > Date.now() ? `${['hackathon', 'workshop', 'event'].includes(o.kind) ? 'takes place' : 'starts'} ${dayText(iso(o.start))}` : '',
      verb === '' && o.opened ? (fresh(o) ? 'just opened' : `open since ${sinceText(o.opened)}`) : ''].filter(Boolean);
    const where = [inTitle(o.org) ? '' : o.org, o.city].filter(Boolean).join(', ');
    const key = o.id || o.name, told = st.told.has(key);
    return `<article class="door ${big ? 'big' : mid ? 'mid' : 'small'}${soon ? ' soon' : ''}${fresh(o) ? ' fresh' : ''}${st.drawn.has(key) ? ' in' : ''}" data-id="${esc(key)}" data-g="${groupOf(o.kind)}" data-w="${soon ? 1.2 : Math.max(1, Math.min(5, (o.score - 40) / 14)).toFixed(1)}"
      style="--k:var(--k-${groupOf(o.kind)});${big ? `--size:${Math.min(28, 21 + (o.score - 82) / 4).toFixed(1)}px` : ''}">
      <a class="door-t" href="${esc(safeUrl(o.url))}" target="_blank" rel="noopener noreferrer" data-do="go">${esc(title)}</a>
      <p class="door-m">${esc([where, ...facts].filter(Boolean).map(cap).join('. ').replace(/\.\./g, '.'))}${facts.length || where ? '.' : ''}</p>
      ${o.say && (big || soon || told) ? `<p class="door-s">${esc(o.say)}</p>` : ''}
      ${big || mid ? wick(o) : ''}
      ${told ? `<p class="door-q">${foundOn(o.srcs)} ${o.evidence ? `The page says: <q>${esc(o.evidence)}</q>` : ''} ${o.seenAt ? `<a href="${esc(safeUrl(o.seenAt))}" target="_blank" rel="noopener noreferrer">Read it there</a>` : ''}</p>` : ''}
      ${soon ? '' : `<p class="door-a"><button data-do="applied">I applied</button><button data-do="off">Not for me</button><button data-do="tell">${told ? 'Less' : o.say && !big ? 'Tell me more' : 'How do you know?'}</button></p>`}
    </article>`;
  }

  function render() {
    const el = $('#opps');
    load();
    if (!data) { el.innerHTML = `<p class="opps-lead">${error ? `The list could not be read (${esc(error)}). It tries again in a few minutes.` : 'Reading the list…'}</p>`; return; }
    const on = (o) => !st.off.includes(groupOf(o.kind)), every = items().filter(said), live = every.filter((o) => !dealt(o)), hidden = every.length - live.length;
    const list = live.filter(on), floor = st.all || S.q ? 0 : 55, shown = list.filter((o) => o.score >= floor), rest = list.length - shown.length;
    const next = (data.next || []).map((n) => ({ ...n, score: 60, title: n.name })).filter((o) => on(o) && said(o) && o.about > Date.now() - 7 * DAY);
    const by = new Map();
    for (const o of [...shown, ...next]) { const { day } = momentOf(o); by.set(day, [...(by.get(day) || []), o]); }
    const days = [...by.keys()].sort((a, b) => (a === 'now' ? -1 : b === 'now' ? 1 : a < b ? -1 : 1));
    let last = today();
    const moments = days.map((day) => {
      const gap = day === 'now' ? 0 : Math.max(0, (noon(day) - noon(last)) / DAY); if (day !== 'now') last = day;
      const l = by.get(day).sort((a, b) => (a.about ? 1 : 0) - (b.about ? 1 : 0) || b.score - a.score);
      return `<section class="moment" data-day="${day}" style="--gap:${Math.round(Math.min(120, 26 + gap * 3))}px">
        <header class="when">${day === 'now' ? '<b>Now</b><span>open, no closing date</span>' : `<b>${dayText(day)}</b><span>${dayText(day, { weekday: 'long' })}, ${inDays(day)}</span>`}</header>
        <div class="doors">${l.map(door).join('')}</div></section>`;
    });
    const sweep = data.sweep, notes = [
      sweep && `The last weekly search from scratch, on ${dayText(iso(sweep.at))}, came back with ${sweep.found} things. ${sweep.missed.length ? `${sweep.missed.length === 1 ? 'One was' : `${cap(count(sweep.missed.length))} were`} missing here and ${sweep.missed.length === 1 ? 'has' : 'have'} been added: ${sweep.missed.slice(0, 6).join(', ')}.` : 'All of them were already here.'}`,
      data.blind?.length && `${data.blind.join(', ')} could not be read for more than a day, so look there yourself.`,
      `Updated ${app.agoText(Date.parse(data.at))} by ${data.by === 'cloud' ? 'GitHub, while the Mac was away' : 'the Mac'}.`].filter(Boolean);
    const html = `
      <p class="opps-lead">${S.q ? `${cap(count(shown.length + next.length))} match “${esc(S.q)}”.` : headline(live)}</p>
      <p class="opps-kinds">On the line: ${Object.entries(GROUPS).map(([g, [label]]) => `<button data-group="${g}" aria-pressed="${!st.off.includes(g)}" style="--k:var(--k-${g})">${label}</button>`).join(', ').replace(/, ([^,]*)$/, ' and $1')}.</p>
      <div class="river"><svg class="lines" aria-hidden="true"></svg>${moments.join('') || '<p class="opps-lead">Nothing here with these switched on.</p>'}</div>
      <p class="opps-foot">${rest && !S.q ? `<button data-do="all">Show ${rest} smaller ones too</button> ` : st.all ? '<button data-do="all">Show only the best again</button> ' : ''}${hidden ? `<button data-do="dealt">${st.dealt ? 'Hide' : 'Show'} ${hidden === 1 ? 'the one' : `the ${count(hidden)}`} you dealt with</button>` : ''}</p>
      ${st.dealt && hidden ? `<p class="opps-dealt">${every.filter(dealt).map((o) => `${esc(plain(o.title))} <button data-do="back" data-back="${esc(o.id)}">put it back</button>`).join('<br>')}</p>` : ''}
      <p class="opps-notes"></p>`;
    const same = html === st.html && $('.river', el);
    if (!same) { st.html = html; el.innerHTML = html; }
    $('.opps-notes', el).textContent = notes.join(' ');
    if (!same) draw();
  }

  /** The line and its branches, drawn to wherever the text ended up. */
  function draw() {
    const river = $('#opps .river'), svg = river && $('.lines', river);
    if (!svg || !river.clientWidth) return;
    const W = river.clientWidth, H = river.scrollHeight, box = river.getBoundingClientRect(), wide = W > 720, X = parseFloat(getComputedStyle(river).getPropertyValue('--spine')), still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const sx = (y) => X + Math.sin(y / 150) * (wide ? 9 : 2.5);
    let line = `M${sx(0).toFixed(1)} 0`; for (let y = 14; y <= H; y += 14) line += `L${sx(y).toFixed(1)} ${y}`;
    const out = [], stops = [];
    for (const m of river.querySelectorAll('.moment')) {
      const y = m.querySelector('.when').getBoundingClientRect().top - box.top + (wide ? 21 : 14), day = m.dataset.day, d = day === 'now' ? 0 : (noon(day) - Date.now()) / DAY;
      stops.push(`<stop offset="${(y / H).toFixed(4)}" style="stop-color:var(${day === 'now' || d > 32 ? '--line-strong' : d <= 8 ? '--bad' : '--warn'})"/>`);
      out.push(`<circle class="node" cx="${sx(y).toFixed(1)}" cy="${y.toFixed(1)}" r="${wide ? 5 : 4}"/>`);
      for (const a of m.querySelectorAll('.door')) {
        const t = a.querySelector('.door-t').getClientRects()[0], x1 = t.left - box.left - (wide ? 14 : 8), y1 = t.top - box.top + t.height / 2, y0 = Math.max(y, y1 - (wide ? 58 : 26)), x0 = sx(y0), id = `b${out.length}`;
        const d1 = `M${x0.toFixed(1)} ${y0.toFixed(1)}C${(x0 + 3).toFixed(1)} ${(y0 + (y1 - y0) * 0.8).toFixed(1)} ${(x0 + (x1 - x0) * 0.45).toFixed(1)} ${y1.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`;
        out.push(`<path id="${id}" class="branch${a.classList.contains('soon') ? ' soon' : ''}${a.classList.contains('in') ? ' in' : ''}" d="${d1}" pathLength="1" style="stroke:var(--k-${a.dataset.g});stroke-width:${a.dataset.w}"/>`);
        if (a.classList.contains('fresh') && !still) for (const wait of [0, 1.1]) out.push(`<circle class="run" r="3" style="fill:var(--k-${a.dataset.g})"><animateMotion dur="2.2s" begin="${wait}s" repeatCount="indefinite" path="${d1}"/></circle>`);
        a.dataset.b = id;
      }
    }
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.style.height = `${H}px`;
    svg.innerHTML = `<defs><linearGradient id="time" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${H}">${stops.join('')}</linearGradient></defs><path class="line" d="${line}"/><path class="line lit" d="${line}" pathLength="1"/>${out.join('')}`;
    watcher?.disconnect();
    const seen = (a) => { st.drawn.add(a.dataset.id); a.classList.add('in'); $(`#${a.dataset.b}`, svg)?.classList.add('in'); };
    if (still || !('IntersectionObserver' in window)) river.querySelectorAll('.door').forEach(seen);
    else {
      watcher = new IntersectionObserver((l) => l.forEach((e) => { if (e.isIntersecting) { seen(e.target); watcher.unobserve(e.target); } }), { rootMargin: '0px 0px -6% 0px' });
      river.querySelectorAll('.door:not(.in)').forEach((a) => watcher.observe(a));
    }
    follow();
  }
  /** The part of the line you have read is lit: how far into the year you are. */
  function follow() {
    const river = $('#opps .river'), lit = river && $('.line.lit', river);
    if (!lit) return;
    const r = river.getBoundingClientRect(); lit.style.strokeDashoffset = String(1 - Math.min(1, Math.max(0, (innerHeight * 0.62 - r.top) / r.height)));
  }

  $('#view-opps').addEventListener('click', (e) => {
    const g = e.target.closest('[data-group]')?.dataset.group;
    if (g) { st.off = st.off.includes(g) ? st.off.filter((x) => x !== g) : [...st.off, g]; if (st.off.length === Object.keys(GROUPS).length) st.off = []; LS.set('radar.opps.off', st.off); return render(); }
    const b = e.target.closest('[data-do]'), id = e.target.closest('[data-id]')?.dataset.id, o = id && items().find((x) => x.id === id);
    if (!b) return;
    if (b.dataset.do === 'go' && o) S.pendingApply = { id: o.id, at: Date.now(), job: { id: o.id, c: plain(o.title), t: o.title, u: o.url, l: [o.city].filter(Boolean), tr: o.tier, fs: o.opened || o.first, type: TYPE[o.kind] } };
    const as = o && { id: o.id, c: o.org || o.title, t: o.title, u: o.url, l: [o.city].filter(Boolean), tr: o.tier, fs: o.opened || o.first, type: TYPE[o.kind] };
    switch (b.dataset.do) {
      case 'applied': return app.markApplied(as);
      case 'off': return app.dismissJob(as);
      case 'tell': if (st.told.has(id)) st.told.delete(id); else st.told.add(id); return render();
      case 'all': st.all = !st.all; return render();
      case 'dealt': st.dealt = !st.dealt; return render();
      case 'back': return app.putBack(b.dataset.back);
      default:
    }
  });
  addEventListener('scroll', () => { if (S.tab === 'opps' && !raf) raf = requestAnimationFrame(() => { raf = 0; follow(); }); }, { passive: true });
  let width = 0;
  new ResizeObserver(([x]) => { if (Math.abs(x.contentRect.width - width) > 1) { width = x.contentRect.width; if (S.tab === 'opps') draw(); } }).observe($('#view-opps'));

  /** For the tab: good ones that opened in the last three days and are not dealt with. */
  const news = () => items().filter((o) => fresh(o) && o.score >= 60 && !dealt(o)).length;
  return { render, load, news };
}
