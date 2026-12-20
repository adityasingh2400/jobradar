// Top picks: the best internships, hackathons, fellowships and residencies right now. What just opened leads with how
// long ago that was, the others with the days left to apply. The day of the event leads nothing.
const FEED = "https://raw.githubusercontent.com/adityasingh2400/jobradar/opps/top.json";
const KIND = { internship: "Internship", hackathon: "Hackathon", fellowship: "Fellowship", residency: "Residency", program: "Program", competition: "Competition", grant: "Grant" };

// from start.js, as they are
const FULL = { maxWidth: "infinity", maxHeight: "infinity" };
const DAY = 86400000;
const dayAt = (year, month, day) => Date.UTC(year, month - 1, day) / DAY;
const FORMATS = new Map(), formatOf = (locale, options) => { const key = locale + JSON.stringify(options); if (!FORMATS.has(key)) FORMATS.set(key, new Intl.DateTimeFormat(locale, options)); return FORMATS.get(key); };
const dayOf = (when, zone) => {
  if (typeof when === "string" && /^\d{4}-\d{2}-\d{2}([T ][\d:.]+)?$/.test(when)) return dayAt(+when.slice(0, 4), +when.slice(5, 7), +when.slice(8, 10));
  if (typeof when === "number" && Math.abs(when) < 1e7) return when;
  const date = new Date(typeof when === "number" && when >= 1e9 && when < 4e9 ? when * 1000 : when ?? NaN), p = {};
  if (isNaN(date)) return NaN;
  for (const { type, value } of formatOf("en-US", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(date)) p[type] = +value;
  return dayAt(p.year, p.month, p.day);
};
const sayDay = (day, locale, options = { weekday: "short", month: "short", day: "numeric" }) => formatOf(locale, { ...options, timeZone: "UTC" }).format(new Date(day * DAY));
const daysUntil = (when, now, zone) => dayOf(when, zone) - dayOf(now, zone);
const midnights = (now, n = 3) => Array.from({ length: n }, (_, i) => { const d = new Date(now); return { at: new Date(d.getFullYear(), d.getMonth(), d.getDate() + i + 1).getTime() + 1000, state: {} }; });
const system = ({ ground = { light: "#FFFFFF", dark: "#1F1F1F" }, well = { light: "#F4F4F4", dark: "#2C2C2C" }, ink = { light: "#1A1A1A", dark: "#EFEFEF" }, gray = { light: "#1A1A1AB3", dark: "#EFEFEFB3" }, accent = ink, muted = { light: "#1A1A1A9E", dark: "#EFEFEF8C" } } = {}) => {
  const t = (s, font, weight, o = {}) => Text(String(s), { font, weight, color: ink, lineLimit: 1, ...o });
  return { ground, well, ink, gray, accent, muted, t, second: (s, font = 15, o = {}) => t(s, font, "regular", { color: gray, ...o }),
    round: (icon, label, action, args, o) => Button({ action, args, hidden: o?.hidden }, Icon(icon, { label, font: 17, color: gray, width: 32, height: 32, ...o, hidden: undefined })),
    root: { containerBackground: { linear: [ground, ground] }, tint: accent, color: ink, lineGap: 3, padding: 4, ...FULL } };
};
const { ink, gray, accent, t, second, round, root } = system({ ground: { light: "#FFFFFF", dark: "#111318" }, ink: { light: "#111827", dark: "#F3F5F9" }, gray: { light: "#111827B3", dark: "#F3F5F9B3" }, accent: { light: "#1D5FE0", dark: "#7CA8FF" } });
const LEFT = { textAlign: "leading", maxWidth: "infinity", frameAlign: "leading" };

// What is still worth showing: not hidden, not past.
const live = ctx => (ctx.state.items || []).filter(o => !ctx.state.hid.includes(o.id) && (!o.deadline || o.deadline > ctx.now) && (!o.start || o.start > ctx.now || o.deadline));
// The value that leads each pick: due within 3 days first, then "3h ago" for what just opened (3 days, or 2 weeks with no deadline), then the days left, else open.
const HOUR = 3600000, NEW = 72 * HOUR;
const lead1 = (o, ctx) => {
  const age = o.opened ? Math.max(0, ctx.now - o.opened) : Infinity, n = o.deadline ? Math.max(0, daysUntil(o.deadline, ctx.now, ctx.timeZone)) : null;
  if (n === null ? age < 14 * DAY : age < NEW && n > 3) {
    const h = Math.floor(age / HOUR), days = Math.max(1, -daysUntil(o.opened, ctx.now, ctx.timeZone)), short = h < 1 ? "Just now" : h < 24 ? h + "h ago" : days + "d ago", verb = o.kind === "internship" ? "Posted" : "Opened";
    return { fresh: age < NEW, n, big: h < 1 ? "New" : h < 24 ? h + "h" : days + "d", unit: h < 1 ? "now" : "ago", row: short, hero: verb + " " + short.toLowerCase(), small: short, under: verb.toLowerCase(), verb };
  }
  if (n === null) return { n, big: "Open", unit: "now", row: "Open", hero: "Open now", small: "Open", under: "right now" };
  const days = n === 1 ? "1 day" : n + " days";
  return { n, big: String(n), unit: n === 1 ? "day" : "days", row: n === 0 ? "Today" : n > 99 ? Math.round(n / 30) + " mo" : days, hero: n === 0 ? "Due today" : days + " left", small: n === 0 ? "Today" : days, under: n === 0 ? "last day to apply" : "left to apply" };
};
const dateOf = (when, ctx) => sayDay(dayOf(when, ctx.timeZone), ctx.locale, { month: "short", day: "numeric" });
const money = n => (n >= 1e6 ? "$" + Math.round(n / 1e5) / 10 + "M" : n >= 1000 ? "$" + Math.round(n / 1000) + "K" : "");
// As many facts as fit on one line, the most useful first.
const facts = (o, ctx, max, parts) => parts.filter(Boolean).reduce((s, p) => (s && (s + " · " + p).length > max ? s : s ? s + " · " + p : p.length > max ? "" : p), "");
const meta = (o, ctx, max, hero) => { const l = lead1(o, ctx); return facts(o, ctx, max, [!hero && l.verb, o.deadline ? "Apply by " + dateOf(o.deadline, ctx) : "", o.sub, o.prize ? money(o.prize) : "", !l.verb && o.opened ? "Open since " + dateOf(o.opened, ctx) : "", o.city, !o.sub && o.kind !== "internship" ? KIND[o.kind] : ""]); };

widget = {
  layout: 2,
  initialState: { items: [], hid: [], at: 0 },
  refreshMinutes: 30,
  async load(ctx) {
    const r = await fetch(FEED);
    if (!r.ok) throw new Error("HTTP " + r.status + " for the picks: " + (await r.text()).slice(0, 200));
    const d = await r.json();
    if (!Array.isArray(d.top)) throw new Error("The picks have another shape");
    ctx.state.items = d.top.filter(o => o && o.id && /^https:\/\/[^\/?#]/.test(o.url || "")).slice(0, 12).map(o => ({ id: String(o.id), head: String(o.head || o.org || "").slice(0, 26), sub: String(o.sub || "").slice(0, 26), short: String(o.short || o.title || "").slice(0, 50), kind: KIND[o.kind] ? o.kind : "program", city: String(o.city || "").slice(0, 24), url: o.url, start: +o.start || 0, deadline: +o.deadline || 0, prize: +o.prize || 0, opened: +o.opened || 0 }));
    ctx.state.at = Date.parse(d.at) || 0;
    ctx.state.hid = ctx.state.hid.filter(id => ctx.state.items.some(o => o.id === id));
  },
  timeline(ctx) { return [1, 2, 4, 8].map(h => ({ at: ctx.now + h * HOUR, state: {} })).concat(midnights(ctx.now)).sort((a, b) => a.at - b.at); },
  relevantNow(ctx) { return live(ctx).some(o => (o.opened && ctx.now - o.opened < 8 * HOUR) || (o.deadline > 0 && daysUntil(o.deadline, ctx.now, ctx.timeZone) <= 2)); },
  leftOut: { small: ["hide", "undo", "refresh"], medium: ["hide", "undo"] },
  actions: {
    async refresh(ctx) { await widget.load(ctx); },
    hide(ctx, args) { if (!ctx.state.hid.includes(args.id)) ctx.state.hid.push(args.id); },
    undo(ctx) { ctx.state.hid.pop(); },
  },
  render(ctx) {
    const f = ctx.family, H = ctx.height, list = live(ctx), top = list[0], small = f === "small", xl = f === "extraLarge", wide = f === "extraWide", tall = f === "large" || xl || wide;
    const base = { ...root, spacing: 0, align: "leading" }, headed = { ...base, padding: { horizontal: 4, bottom: 4 } };
    const at = { frameAlign: f === "medium" || wide ? "trailing" : "topTrailing" }, again = round("arrow-clockwise", "Refresh", "refresh", {}, at);
    // Undo and refresh keep the top right corner in every state, so a finger can tap twice.
    const corner = tall ? HStack({ spacing: 8 }, round("arrow-bend-up-left", "Bring back the last hidden pick", "undo", {}, { hidden: !ctx.state.hid.length, ...at }), again) : again;
    if (!top) return VStack(base, HStack({ align: "top", maxWidth: "infinity" }, Icon("flag", { font: small ? 28 : 34, style: "duotone", color: ink, fill: accent }), Spacer(), small ? null : corner), Spacer(),
      t(ctx.loadError ? "No picks now" : ctx.state.at ? "All caught up" : "Top picks", tall ? 28 : small ? 17 : 20, "bold", LEFT), second(ctx.loadError ? "Again soon" : ctx.state.at ? "New picks soon" : "One moment", 15, { padding: { top: 4 } }));
    const old = ctx.state.at && ctx.now - ctx.state.at > 2 * DAY;
    const title = n => old ? HStack({ spacing: 4, ...LEFT }, second("From", 15), second(sayDay(dayOf(ctx.state.at, ctx.timeZone), ctx.locale, { month: "short", day: "numeric" }), 15)) : t(n, 17, "semibold", { minScale: 0.8, ...LEFT });
    // The motif: the time, on one left edge, in the accent when it just opened. A row is 1 line for what it is and 1 for its facts.
    const row = (o, h, max, o2 = {}) => Link(o.url, HStack({ align: "top", spacing: 8, maxWidth: "infinity", frameAlign: "leading", height: h, ...o2 }, t(lead1(o, ctx).row, 13, "bold", { color: lead1(o, ctx).fresh ? accent : ink, accentable: true, width: 56, frameAlign: "leading", padding: { top: (h - 36) / 2 } }),
      VStack({ align: "leading", spacing: 4, maxWidth: "infinity", padding: { top: (h - 36) / 2 } }, t(o.head, 13, "semibold", LEFT), second(meta(o, ctx, max), 13, LEFT))));

    if (small) { const h = H - 68;
      return VStack(headed, List({ id: "picks", spacing: 0 }, Header({ height: 32 }, t("Picks", 15, "semibold", LEFT)), list.map(o => { const d = lead1(o, ctx);
        return VStack({ align: "leading", spacing: 2, height: h, maxWidth: "infinity", frameAlign: "topLeading" }, Link(o.url, t(d.small, 28, "bold", { color: d.fresh ? accent : ink, accentable: true, height: 34 })), second(d.under, 13), Spacer({ minLength: 0 }), t(o.head, 13, "semibold", { lineLimit: 2, ...LEFT })); }))); }

    if (f === "medium") return ZStack({ ...headed, align: "topTrailing" }, List({ id: "picks", spacing: 0 }, Header({ height: 32, spacing: 8, padding: { trailing: 32 } }, title("Top picks")), list.map(o => row(o, (H - 68) / 2, 29))), corner);

    // The tall families: the first pick with a large number, the others as rows, each with a way to put it away.
    const hide = o => round("x", "Hide, " + o.head, "hide", { id: o.id }, { frameAlign: "trailing" });
    const d = lead1(top, ctx), leadH = wide ? 150 : 82, big = wide ? 34 : 28;
    const lead = HStack({ align: "top", spacing: 8, height: leadH, maxWidth: "infinity" }, Link(top.url, VStack({ align: "leading", spacing: wide ? 8 : 7, height: leadH, maxWidth: "infinity", frameAlign: "topLeading" },
      t(d.hero, big, "bold", { color: d.fresh ? accent : ink, minScale: 0.75, accentable: true, height: big * 1.22 }), t(wide ? top.short : top.head, wide ? 20 : 15, "semibold", { lineLimit: wide ? 2 : 1, ...LEFT }), second(meta(top, ctx, wide ? 34 : 26, true), wide ? 15 : 13, LEFT))),
      wide ? hide(top) : VStack({ align: "trailing", spacing: 8 }, corner, hide(top)));
    const n = wide ? 5 : xl ? 5 : 4, rowH = Math.floor((H - 72 - (wide ? 0 : leadH + 8) - (xl ? 116 : 0)) / n), rest = list.slice(1);
    const rows = rest.length ? List({ id: "picks", spacing: 0 }, Header({ height: 32, spacing: 8, padding: { trailing: wide ? 72 : 0 } }, title("Next up")), rest.map(o => HStack({ spacing: 8, height: rowH, maxWidth: "infinity" }, row(o, rowH, 24), hide(o))))
      : VStack({ align: "leading", ...FULL, frameAlign: "topLeading" }, second("Nothing else for now", 15));
    // extraLarge and the iPad add the next 8 weeks: a dot for each day, filled where a pick is due.
    const today = dayOf(ctx.now, ctx.timeZone), marks = Array(56).fill(0);
    for (const o of list) { const k = lead1(o, ctx).n; if (k !== null && k < 56) marks[k] = 1; }
    const dots = Dots({ data: marks, columns: 14, gap: 0.4, color: accent, today: 0, maxWidth: "infinity", height: wide ? 92 : 80, label: "Days with a deadline in the next 8 weeks" });
    const weeks = VStack({ align: "leading", spacing: 8, height: wide ? 120 : 104, maxWidth: "infinity" }, second("Deadlines, next 8 weeks", 15, { height: 18, ...LEFT }), dots);
    if (wide) { const w = (ctx.width - 72) / 2, col = { width: w, maxHeight: "infinity" };
      return HStack({ ...root, align: "top", spacing: 32 }, VStack({ align: "leading", spacing: 0, ...col, frameAlign: "topLeading" }, lead, Spacer({ minLength: 0 }), weeks), ZStack({ align: "topTrailing", ...col }, rows, corner)); }
    return VStack({ ...base, spacing: 12, padding: { horizontal: 4, top: 4 } }, lead, xl ? weeks : null, rows);
  },
  extraWide: ctx => widget.render(ctx),
  lockScreen: {
    circular: ctx => { const o = live(ctx)[0], d = o && lead1(o, ctx); return VStack({ spacing: 0 }, t(d ? d.big : "0", 20, "bold", { color: undefined, minScale: 0.6 }), Text(d ? d.unit : "picks", { font: 13, lineLimit: 1 })); },
    rectangular: ctx => { const o = live(ctx)[0], d = o && lead1(o, ctx); return VStack({ align: "leading", spacing: 0, maxWidth: "infinity", frameAlign: "leading" }, Text(d ? d.hero : "Top picks", { font: 15, weight: "semibold", lineLimit: 1 }), Text(o ? o.head : "None right now", { font: 15, lineLimit: 2 })); },
    inline: ctx => { const o = live(ctx)[0], d = o && lead1(o, ctx); return Text(d ? d.small + ": " + KIND[o.kind].toLowerCase() : "No picks right now"); },
  },
};
