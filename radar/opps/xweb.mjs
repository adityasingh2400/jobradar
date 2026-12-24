// Reads X searches in a Chrome of its own (profile ~/.jobradar/chrome-x, signed in once by hand).
// Read only and deliberately light: the few searches where things drop first every hour by day, the others a few times
// a day, a few tabs at a time. It never likes, follows or posts, and does nothing to look like a person. If X asks for a login, a check or a pause, it stops
// for a day and says so, instead of trying again.

import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanUrl, DAY } from './lib.mjs';

const PORT = 9344;
const PROFILE = join(process.env.HOME, '.jobradar', 'chrome-x');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const MARK = join(PROFILE, 'signed-in'); // set once he has signed in, so that no browser starts for nothing before
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function version() {
  try { return await (await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(2000) })).json(); } catch { return null; }
}

/** At least one ordinary page is open. */
async function usable() {
  try { return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(3000) })).json()).some((t) => t.type === 'page' && !/^chrome:\/\/newtab/.test(t.url)); } catch { return false; }
}

async function quit(v) {
  await new Promise((done) => {
    const ws = new WebSocket(v.webSocketDebuggerUrl), t = setTimeout(done, 5000);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    ws.onclose = ws.onerror = () => { clearTimeout(t); done(); };
  });
  for (let i = 0; i < 40 && (await version()); i++) await sleep(250);
  if (await version()) throw new Error('the X browser did not quit');
}

/** Pages worth keeping the browser open for: not blank, and not opened by this run. Exported for the tests. */
export const others = (pages, mine = new Set()) => pages.filter((t) => t.type === 'page' && !mine.has(t.id) && !/^(about:blank|chrome:\/\/(newtab|new-tab-page)\b.*)?$/.test(t.url || ''));

class Browser {
  static async open({ show = false, url = 'about:blank' } = {}) {
    let v = await version(), started = false;
    // Chrome stays alive after its last window is closed, and then refuses every request ("Browser context management is
    // not supported"). A lone new-tab page does the same. Quit it and start again in the background.
    if (v && !(await usable())) { await quit(v); v = null; }
    if (!v) {
      mkdirSync(PROFILE, { recursive: true });
      const args = [`--user-data-dir=${PROFILE}`, `--remote-debugging-port=${PORT}`, '--no-first-run', '--no-default-browser-check',
        '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', show ? url : '--no-startup-window'];
      // -g and -j are not enough: a startup window still jumps to the front for a few seconds. Without one it never does.
      started = true;
      spawn('/usr/bin/open', [...(show ? [] : ['-g', '-j']), '-n', '-a', 'Google Chrome', '--args', ...args], { stdio: 'ignore', detached: true }).unref();
      for (let i = 0; i < 40 && !v; i++) { await sleep(500); v = await version(); }
      if (!v) throw new Error('the X browser did not start');
    }
    const b = new Browser();
    b.ws = new WebSocket(v.webSocketDebuggerUrl);
    b.n = 0; b.wait = new Map(); b.mine = new Set();
    await new Promise((ok, no) => { b.ws.onopen = ok; b.ws.onerror = () => no(new Error('could not reach the X browser')); });
    b.ws.onmessage = (m) => { const d = JSON.parse(m.data), w = b.wait.get(d.id); if (w) { b.wait.delete(d.id); d.error ? w.no(new Error(d.error.message)) : w.ok(d.result); } };
    // a minimized window for the tabs to live in, off his screen
    if (started && !show) b.mine.add((await b.send('Target.createTarget', { url: 'about:blank', newWindow: true, background: true, windowState: 'minimized' })).targetId);
    return b;
  }

  send(method, params = {}, sessionId) {
    const id = ++this.n;
    return new Promise((ok, no) => {
      const t = setTimeout(() => { this.wait.delete(id); no(new Error(`${method} timed out`)); }, 30_000);
      this.wait.set(id, { ok: (r) => { clearTimeout(t); ok(r); }, no: (e) => { clearTimeout(t); no(e); } });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  async tab(url) {
    const { targetId } = await this.send('Target.createTarget', { url, background: true });
    this.mine.add(targetId);
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    return {
      eval: async (expression) => (await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId)).result?.value,
      close: () => this.send('Target.closeTarget', { targetId }).catch(() => {}),
    };
  }

  /** Signed in? Looks only at whether the cookie exists, never at its value. */
  async signedIn() {
    const { cookies } = await this.send('Storage.getCookies');
    return cookies.some((c) => c.name === 'auth_token' && /(^|\.)x\.com$/.test(c.domain));
  }

  close() { this.ws.close(); }

  /** Done reading: quit, so no blank window is left on his screen. Stays only if he has a page of his own open in it. */
  async finish() {
    this.close();
    const v = await version();
    if (!v) return;
    const pages = await (await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(3000) })).json();
    if (!others(pages, this.mine).length) await quit(v);
  }
}

const READ = `(() => [...document.querySelectorAll('article[data-testid="tweet"]')].map((a) => {
  const time = a.querySelector('a[href*="/status/"] time');
  return { text: a.querySelector('[data-testid="tweetText"]')?.innerText || '', by: a.querySelector('[data-testid="User-Name"] a')?.getAttribute('href')?.slice(1) || '',
    url: time?.parentElement?.href || '', at: time?.getAttribute('datetime') || '', likes: a.querySelector('[data-testid="like"], [data-testid="unlike"]')?.getAttribute('aria-label') || '',
    ad: !time, links: [...a.querySelectorAll('[data-testid="tweetText"] a[href^="https://t.co"], [data-testid="card.wrapper"] a[href^="https://t.co"]')].map((l) => [l.href, l.innerText]) };
}))()`;
const STATE = `(() => { const t = document.body?.innerText || ''; return { n: document.querySelectorAll('article[data-testid="tweet"]').length, path: location.pathname,
  none: /No results for/i.test(t), bad: /unusual (login )?activity|confirm (you.re|it.s you)|verify (you|your)|your account (has been|is) (locked|suspended)|rate limit|try again later/i.test(t) ? t.slice(0, 160) : '' }; })()`;

async function unshorten(u) {
  try { const r = await fetch(u, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(8000) }); return cleanUrl(r.headers.get('location') || '') || null; } catch { return null; }
}

/** Run the configured searches. Returns { posts, note }. `state` remembers pauses and what was seen. */
export async function readX(cfg, state, { log = () => {}, force = false } = {}) {
  const now = Date.now();
  if (state.pausedUntil > now && !force) return { posts: [], note: `paused until ${new Date(state.pausedUntil).toISOString().slice(0, 16)}: ${state.why}` };
  const hour = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: 'America/Los_Angeles' }).format(now));
  if (!force && (hour < cfg.x.day[0] || hour >= cfg.x.day[1])) return { posts: [], note: 'asleep' };
  state.last ??= {};
  const due = cfg.x.queries.filter((e) => force || now - (state.last[e.q] || 0) > (e.hot ? cfg.x.hotHours : cfg.x.restHours) * 3_600_000 - 5 * 60_000);
  if (!due.length) return { posts: [], note: 'not due yet' };
  if (!existsSync(MARK) && !(await version())) return { posts: [], note: 'not signed in: run `node radar/opps/run.mjs x-login`' };
  const b = await Browser.open();
  const posts = new Map();
  let stop = '';
  try {
    if (await b.signedIn()) writeFileSync(MARK, ''); else rmSync(MARK, { force: true });
    if (!existsSync(MARK)) return { posts: [], note: 'not signed in: run `node radar/opps/run.mjs x-login`' };
    const since = new Date(now - 4 * DAY).toISOString().slice(0, 10);
    const queue = due.map((e) => ({ ...e, text: e.q.replaceAll('{since}', since) }));
    const worker = async () => {
      while (queue.length && !stop) {
        const { q: raw, hot, text: q } = queue.shift(), scrolls = hot && !force ? 0 : cfg.x.scrolls;
        const tab = await b.tab(`https://x.com/search?q=${encodeURIComponent(q)}&src=typed_query&f=live`);
        try {
          let s;
          for (let i = 0; i < 24; i++) { await sleep(700); s = await tab.eval(STATE).catch(() => null); if (s && (s.n || s.none || s.bad)) break; }
          if (s?.bad || /login|account\/access/.test(s?.path || '')) { stop = s.bad || 'X asked for a login'; break; }
          for (let k = 0; k <= scrolls && s?.n; k++) {
            for (const p of (await tab.eval(READ)) || []) if (!p.ad && p.url && !posts.has(p.url)) posts.set(p.url, { ...p, q });
            if (k < scrolls) { await tab.eval('window.scrollBy(0, innerHeight * 2)'); await sleep(1600); }
          }
          if (s?.n || s?.none) state.last[raw] = now;
          if (force) log(`x: ${s?.n ? 'read' : 'nothing for'} ${q.slice(0, 70)}`);
        } finally { await tab.close(); }
        await sleep(1500);
      }
    };
    await Promise.all(Array.from({ length: cfg.x.tabs }, worker));
  } finally { await b.finish().catch((e) => log('x: the browser stayed open:', e.message)); }
  if (stop) { state.pausedUntil = now + DAY; state.why = stop.replace(/\s+/g, ' '); return { posts: [], note: `X stopped us, pausing a day: ${state.why}` }; }
  state.ran = now; state.seen ??= {};
  const fresh = [...posts.values()].filter((p) => !state.seen[p.url]);
  for (const p of fresh) state.seen[p.url] = now;
  for (const [u, t] of Object.entries(state.seen)) if (now - t > 14 * DAY) delete state.seen[u];
  for (const p of fresh) p.links = (await Promise.all(p.links.slice(0, 4).map(async ([h, label]) => (await unshorten(h)) || cleanUrl('https://' + String(label).replace(/…$/, ''))))).filter((u) => u && !/^https:\/\/(x|twitter|t)\.co?m?\//.test(u));
  return { posts: fresh.map(({ text, by, url, at, likes, links }) => ({ text: text.slice(0, 600), by, url: cleanUrl(url), at, likes: Number((likes.match(/\d+/) || [0])[0]), links })), note: `${due.length} searches, ${posts.size} posts, ${fresh.length} new` };
}

export async function login() {
  const running = await version();
  const b = await Browser.open({ show: true, url: 'https://x.com/login' });
  if (running) await b.send('Target.createTarget', { url: 'https://x.com/login', newWindow: true });
  try { execFileSync('osascript', ['-e', `tell application "System Events" to set frontmost of (first process whose unix id is ${execFileSync('pgrep', ['-f', `user-data-dir=${PROFILE} --remote`], { encoding: 'utf8' }).trim().split('\n')[0]}) to true`]); } catch { /* it is open, just not in front */ }
  console.log('A Chrome window is open at x.com. Sign in there once; this waits up to 10 minutes.');
  for (let i = 0; i < 200; i++) { if (await b.signedIn()) { writeFileSync(MARK, ''); console.log('Signed in.'); b.close(); return true; } await sleep(3000); }
  b.close(); return false;
}
