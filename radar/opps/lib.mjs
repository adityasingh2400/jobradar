// Shared pieces of the opportunity radar: text → facts (prizes, dates, high-school-only), names, places.

export const DAY = 86_400_000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "SB Hacks XIII", "LA Hacks 27", "TreeHacks 2027" → "sb hacks", "la hacks", "treehacks" */
export function normName(s = '') {
  return s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\b(20\d\d|2\d|[ivx]{2,}|\d+(st|nd|rd|th)|edition|annual|the|applications?|open|now)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

/** Canonical link: no tracking, no personal tokens (Luma invites carry ?tk=), one form per event. */
export function cleanUrl(u) {
  try {
    const x = new URL(u);
    if (!/^https?:$/.test(x.protocol)) return null;
    x.protocol = 'https:'; x.hash = '';
    x.hostname = x.hostname.replace(/^www\./, '').replace(/^lu\.ma$/, 'luma.com');
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|tk$|ref|source$|fbclid|gclid|mc_|si$|s$|t$|trk)/i.test(k)) x.searchParams.delete(k);
    if (['luma.com', 'x.com', 'partiful.com'].includes(x.hostname)) x.search = '';
    return x.toString().replace(/\/$/, '');
  } catch { return null; }
}

/** Largest cash figure mentioned near prize words, in dollars (credits are ignored). */
export function prizeOf(text = '') {
  let best = 0;
  for (const m of text.matchAll(/\$\s?(\d[\d,]*(?:\.\d+)?)\s*(k|m|thousand|million)?\b\+?/gi)) {
    const around = text.slice(Math.max(0, m.index - 70), m.index + m[0].length + 45);
    if (!/priz|cash|award|win|grant|pool|bount/i.test(around)) continue;
    if (/^\s*(?:\+\s*)?(?:worth\s+)?(?:of\s+|in\s+)?(?:[\w.]+\s+){0,2}credits?\b/i.test(text.slice(m.index + m[0].length))) continue;
    if (/rais|valuation|series [a-e]|funding round|revenue|arr\b/i.test(around)) continue;
    const u = (m[2] || '')[0]?.toLowerCase();
    best = Math.max(best, Number(m[1].replace(/,/g, '')) * (u === 'k' || u === 't' ? 1e3 : u === 'm' ? 1e6 : 1));
  }
  return best >= 100 && best <= 5e7 ? Math.round(best) : 0;
}

/** Events for school kids. "High schoolers welcome" next to college students is fine. */
export function highSchoolOnly(text = '') {
  if (/\b(high|middle) ?school(er)?s?\b[^.\n]{0,40}\bonly\b|\bonly\b[^.\n]{0,30}\b(high|middle) ?school|\bages? 1[0-4]\s?(-|–|to)\s?1[5-9]\b|\bk-?12\b|\bgrades? \d{1,2}\s?(-|–|to)\s?12\b/i.test(text)) return true;
  return /\b(high|middle) ?school/i.test(text) && !/college|universit|undergrad|all ages|anyone|everyone|professional|engineers/i.test(text);
}

/** A deadline stated in words. `ref` fixes the year when none is written. Returns ms (end of that day, Pacific) or null. */
export function deadlineOf(text = '', ref = Date.now()) {
  const re = new RegExp(`(?:deadline|applications? (?:are )?(?:close|due)|appl(?:y|ications?)[^.\\n]{0,25}\\b(?:by|before|until|through)|regist(?:er|ration)[^.\\n]{0,25}\\b(?:by|before|closes?|until)|closes? on|due(?: by| on)?)[^\\n]{0,45}?\\b(${MONTHS.join('|')})[a-z]*\\.? (\\d{1,2})(?:st|nd|rd|th)?(?:,? (20\\d\\d))?`, 'gi');
  for (const m of text.matchAll(re)) {
    const mo = MONTHS.indexOf(m[1].toLowerCase()), d = Number(m[2]);
    const year = new Date(ref).getUTCFullYear();
    const at = (y) => Date.UTC(y, mo, d + 1, 7, 59); // 11:59 PM Pacific
    if (m[3]) return at(Number(m[3]));
    const t = [year, year + 1].map(at).find((x) => x >= ref - 45 * DAY);
    if (t && t < ref + 320 * DAY) return t;
  }
  return null;
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Which big name runs it: looked for in the title and the hosts, not in the description ("judges from OpenAI"). */
export function hostTier(strings, hosts) {
  // a venue is not a host: half of San Francisco's events are held at the AWS Builder Loft
  const hay = strings.filter(Boolean).join(' | ').replace(/["“”][^"“”]{2,24}["“”]/g, ' ') // nor is a name in quotes
    .replace(/AWS (Builder )?(Gen ?AI )?Loft|GitHub HQ|Google (Cambridge|Community Space)/gi, ' ');
  for (const t of ['S', 'A']) {
    for (const n of hosts[t]) {
      const flags = /^(Meta|Apple|Figure|Modal|Neo|Notion|Cursor|Claude|Figma|Ramp|Scale AI|Iterate|Gemini|Exa|Cognition|Snap|Grok)$/.test(n) ? 'u' : 'iu';
      if (new RegExp(`(?<![\\p{L}\\p{N}])${esc(n)}(?![\\p{L}\\p{N}])`, flags).test(hay)) return { tier: t, name: n };
    }
  }
  return null;
}

export const isNear = (city, near) => !!city && near.some((n) => city.toLowerCase().includes(n.toLowerCase()));
export const isHack = (s = '') => /hack(?!er ?(news|house|space))|buildathon|datathon|build ?day|game ?jam|vibecod/i.test(s);
export const isProgram = (s = '') => /fellow|residen(cy|t program)|accelerator|incubator|cohort|scholars?\b|grants?\b|startup school/i.test(s);

// ---------- when did it open? ----------
const OPEN = /\b(apply (now|here|today)|applications? (are |is )?(now )?(open|live)\b(?! (soon|in|on)\b)|now accepting|accepting applications|regist(er|ration) (is |are )?(now )?(open|now)\b(?! (soon|in|on)\b)|start (your )?application)/i;
const SHUT = /\b(applications?|registration)( forms?)? (are |is |have |has )?(now |currently )?(closed|not (yet )?open|opens? (soon|in|on)|opening soon|coming soon)\b|\bnotify me\b|\bhacker interest form\b|\bcheck back\b/i;
/** What a program's page says about applying: 'open', 'shut' or '?'. */
export const pageState = (text = '') => (SHUT.test(text) ? 'shut' : OPEN.test(text) ? 'open' : '?');

/** @OpenAIDevs, @cerebral_valley: an account that carries a big name. */
const bigHandle = (by, hosts) => [...hosts.S, ...hosts.A].map((n) => n.toLowerCase().replace(/[^a-z0-9]/g, '')).some((n) => { const h = by.toLowerCase().replace(/_/g, ''); return h === n || (n.length >= 5 && h.startsWith(n)); });

/** A post that announces something one can apply to now, from or about a name that counts. */
export const announces = (p, hosts) => (isHack(p.text) || isProgram(p.text))
  && (OPEN.test(p.text) || /\b(announcing|introducing|launching|we.re hosting|join us|apply|register)\b/i.test(p.text))
  && (bigHandle(p.by || '', hosts) || !!hostTier([p.text], hosts));
