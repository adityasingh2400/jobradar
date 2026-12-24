// Shared HTTP client: timeouts, retries with backoff, ETag support,
// per-host + global concurrency limits, and per-host request stats.

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

class Semaphore {
  constructor(n) { this.n = n; this.q = []; }
  async acquire() {
    if (this.n > 0) { this.n--; return; }
    await new Promise((r) => this.q.push(r));
  }
  release() {
    const next = this.q.shift();
    if (next) next(); else this.n++;
  }
}

const DEFAULT_HOST_LIMIT = 4;
const hostLimitOverrides = new Map(Object.entries({
  'boards-api.greenhouse.io': 10,
  'api.lever.co': 6,
  'api.ashbyhq.com': 6,
  'jobs.ashbyhq.com': 10,
  'raw.githubusercontent.com': 6,
  'api.smartrecruiters.com': 4,
  'apply.workable.com': 1,
  'www.linkedin.com': 1,
}));
const hostSems = new Map();
let globalSem = new Semaphore(96);

export const stats = { requests: 0, errors: 0, notModified: 0, bytes: 0, byHost: {} };

export function setGlobalLimit(n) { globalSem = new Semaphore(n); }
export function setHostLimit(host, n) { hostLimitOverrides.set(host, n); hostSems.delete(host); }

function hostSem(host) {
  let s = hostSems.get(host);
  if (!s) {
    // Workday tenants share clusters (wd1/wd3/wd5...), so throttle per cluster, not per tenant.
    const limit = hostLimitOverrides.get(host) ?? DEFAULT_HOST_LIMIT;
    s = new Semaphore(limit);
    hostSems.set(host, s);
  }
  return s;
}

export function limiterKey(host) {
  const wd = host.match(/\.(wd\d+)\.myworkday(jobs|site)\.com$/) || host.match(/^(wd\d+)\.myworkdaysite\.com$/);
  if (wd) return `workday:${wd[1]}`;
  return host;
}

// Hosts that told us to back off for a long time (429 + Retry-After): fail fast locally instead of
// hammering them (which only extends the penalty) until the window passes.
const cooldownUntil = new Map();
const LONG_RETRY_AFTER_S = 60;

// Adaptive pacing per limiter key (a host, or a whole Workday cluster). A bare 429 means "slower",
// not "stop": it pauses the key briefly and widens the gap between requests, and successes narrow it
// again, so the request rate settles just under what the host tolerates instead of hammering it with
// retries. (2026-12-20: 1,355 of 1,675 Workday boards were answering 429 because every board kept its
// own schedule and retried at once.) Waits up to PACE_MAX_WAIT_MS; longer pauses fail fast locally.
const PACE_MAX_WAIT_MS = 90_000;
const PACE_PAUSE_MS = 10_000;
const PACE_ESCALATE_WITHIN_MS = 60_000; // a 429 this soon after a pause ends means the pause was too short
const PACE_PAUSE_MAX_MS = 10 * 60_000;
const PACE_GAP_MIN_MS = 250;
const PACE_GAP_MAX_MS = 5_000;
const pacing = new Map(); // key -> { gap, next, pauseUntil, strikes, strikeAt }

// A security check ("Enable JavaScript and cookies to continue") is not about speed: the site turns programs away.
// Asking again at once only makes it worse, and nothing here pretends to be a browser with a person in front of it.
// So the key rests, each time longer, and a single request finds out whether the answer has changed.
// (2026-12-24: Workday's four big clusters had answered this way since about Dec 20, to 1,440 of its 1,675 boards.)
const CHECK_RE = /_cf_chl_opt|Enable JavaScript and cookies to continue/i;
const REST_MS = [2, 10, 60, 180].map((m) => m * 60_000);
const refused = new Map(); // key -> { n, at, until }
export const restingUntil = (key) => refused.get(key)?.until || 0;
function turnedAway(key, startedAt) {
  const r = refused.get(key) || { n: 0, at: 0, until: 0 };
  if (startedAt < r.at) return; // sent before the last refusal was known
  r.until = Date.now() + REST_MS[Math.min(r.n, REST_MS.length - 1)]; r.n++; r.at = Date.now();
  refused.set(key, r);
}

// Hosts that get one steady stream from the start, not only after they complain.
const steadyGap = (key) => (key.startsWith('workday:') ? 700 : 0);

export function paceState(key) { return pacing.get(key) || null; }
export function resetPacing() { pacing.clear(); refused.clear(); }

async function waitTurn(key, url) {
  if (restingUntil(key) > Date.now()) throw new HttpError('refused', url, 'this site turns programs away; resting');
  let p = pacing.get(key);
  if (!p && steadyGap(key)) pacing.set(key, (p = { gap: 0, next: 0, pauseUntil: 0, strikes: 0, strikeAt: 0 }));
  if (!p) return;
  const now = Date.now();
  const at = Math.max(p.next, p.pauseUntil);
  if (at - now > PACE_MAX_WAIT_MS) {
    throw new HttpError(429, url, `rate-limited; pacing this host for ${Math.round((at - now) / 1000)} more s`);
  }
  p.next = Math.max(now, at) + Math.max(p.gap, steadyGap(key)); // reserve the slot before sleeping, so waiters queue in order
  if (at > now) await sleep(at - now);
}

/** A 429 from a request started at `startedAt`. Requests already in flight before the last strike don't escalate it. */
export function paceRateLimited(key, startedAt = Date.now()) {
  let p = pacing.get(key);
  if (!p) pacing.set(key, (p = { gap: 0, next: 0, pauseUntil: 0, strikes: 0, strikeAt: 0 }));
  if (startedAt < p.strikeAt) return;
  // Escalate only while the host is still angry right after a pause; a 429 after a clean stretch starts over.
  if (Date.now() - p.pauseUntil > PACE_ESCALATE_WITHIN_MS) p.strikes = 0;
  p.strikes++;
  p.strikeAt = Date.now();
  p.gap = Math.min(Math.max(p.gap * 2, PACE_GAP_MIN_MS), PACE_GAP_MAX_MS);
  p.pauseUntil = Math.max(p.pauseUntil, p.strikeAt + Math.min(PACE_PAUSE_MS * 2 ** (p.strikes - 1), PACE_PAUSE_MAX_MS));
}

export function paceOk(key) {
  refused.delete(key);
  const p = pacing.get(key);
  if (!p) return;
  p.gap *= 0.99; // speed back up slowly: about 70 clean answers to halve the gap
  if (p.gap < 20 && Date.now() - p.pauseUntil > PACE_ESCALATE_WITHIN_MS) pacing.delete(key);
}

export class HttpError extends Error {
  constructor(status, url, body = '') {
    super(`HTTP ${status} ${url}`);
    this.status = status;
    this.url = url;
    this.body = String(body).slice(0, 300);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function backoffMs(attempt, retryAfter) {
  const ra = Number(retryAfter);
  if (Number.isFinite(ra) && ra > 0) return Math.min(ra * 1000, 30_000);
  return Math.min(1000 * 2 ** attempt, 8000) + Math.random() * 500;
}

/**
 * request(url, opts) -> { status, data, etag, headers, url, notModified }
 * opts: method, headers, body (object => JSON), timeout (ms), retries, etag, as ('json'|'text'), ua
 */
export async function request(url, opts = {}) {
  const {
    method = 'GET', headers = {}, body, timeout = 25_000, retries = 2, etag, as = 'json', ua = DEFAULT_UA,
  } = opts;
  const host = new URL(url).host;
  const key = limiterKey(host);
  const hs = hostSem(key);
  const hstat = (stats.byHost[key] ??= { requests: 0, errors: 0, notModified: 0 });
  const until = cooldownUntil.get(host) || 0;
  if (until > Date.now()) throw new HttpError(429, url, `host cooling down for ${Math.round((until - Date.now()) / 60000)} more min`);

  await globalSem.acquire();
  await hs.acquire();
  try {
    for (let attempt = 0; ; attempt++) {
      let retryable = true;
      try {
        const h = {
          'user-agent': ua,
          accept: as === 'json'
            ? 'application/json, text/plain, */*'
            : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'accept-language': 'en-US,en;q=0.9',
          ...headers,
        };
        let b = body;
        if (b != null && typeof b === 'object' && !(b instanceof URLSearchParams)) {
          b = JSON.stringify(b);
          if (!Object.keys(h).some((k) => k.toLowerCase() === 'content-type')) h['content-type'] = 'application/json';
        }
        if (etag) h['if-none-match'] = etag;

        try { await waitTurn(key, url); } catch (e) { retryable = false; throw e; }
        const startedAt = Date.now();
        stats.requests++; hstat.requests++;
        const res = await fetch(url, { method, headers: h, body: b, signal: AbortSignal.timeout(timeout), redirect: 'follow' });

        if (res.status === 304) {
          stats.notModified++; hstat.notModified++;
          paceOk(key);
          return { status: 304, notModified: true, etag, headers: res.headers, url: res.url };
        }
        if (res.status === 429 || res.status === 403 || res.status >= 500) {
          const txt = await res.text().catch(() => '');
          if (res.status < 500 && CHECK_RE.test(txt)) { turnedAway(key, startedAt); retryable = false; throw new HttpError('refused', url, 'security check'); }
          if (res.status === 403) { retryable = false; throw new HttpError(403, url, txt); }
          const ra = Number(res.headers.get('retry-after'));
          if (res.status === 429 && Number.isFinite(ra) && ra > LONG_RETRY_AFTER_S) {
            cooldownUntil.set(host, Date.now() + Math.min(ra, 6 * 3600) * 1000);
            retryable = false;
            throw new HttpError(429, url, `rate-limited; cooling down ${Math.round(ra / 60)} min`);
          }
          if (res.status === 429) {
            // Slow the whole key down; the retry below then waits its turn instead of firing in 1-8 s.
            paceRateLimited(key, startedAt);
            if (attempt < retries) continue;
          }
          if (attempt < retries) { await sleep(backoffMs(attempt, res.headers.get('retry-after'))); continue; }
          retryable = false;
          throw new HttpError(res.status, url, txt);
        }
        if (!res.ok) {
          retryable = false;
          throw new HttpError(res.status, url, await res.text().catch(() => ''));
        }
        paceOk(key);
        const text = await res.text();
        stats.bytes += text.length;
        let data = text;
        if (as === 'json') {
          try { data = JSON.parse(text); } catch {
            retryable = false;
            throw new HttpError('badjson', url, text);
          }
        }
        return { status: res.status, data, etag: res.headers.get('etag'), headers: res.headers, url: res.url };
      } catch (e) {
        if (retryable && attempt < retries) { await sleep(backoffMs(attempt)); continue; }
        stats.errors++; hstat.errors++;
        throw e;
      }
    }
  } finally {
    hs.release();
    globalSem.release();
  }
}

export const json = (url, o = {}) => request(url, { ...o, as: 'json' }).then((r) => r.data);
export const text = (url, o = {}) => request(url, { ...o, as: 'text' }).then((r) => r.data);

/** Run fn over items with a concurrency cap; returns results in order ({ok, value|error}). */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { out[idx] = { ok: true, value: await fn(items[idx], idx) }; } catch (error) { out[idx] = { ok: false, error }; }
    }
  });
  await Promise.all(workers);
  return out;
}

/** Minimal HTML entity decode + tag strip, for adapters that scrape HTML. */
export function htmlText(s = '') {
  return String(s)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/\s+/g, ' ')
    .trim();
}
