#!/usr/bin/env python3
"""Public event links found in recent mail (Luma, Devpost, Partiful, MLH ...), as JSON. No AI reads the mail: this only
matches link patterns, and strips personal invite tokens. The collector then looks each link up and keeps public events."""
import json, os, re, sys, urllib.parse
P = os.path.expanduser("~/.claude/skills/apply/scripts/mailapi")
sys.path.insert(0, P)
try:
    import mailapi as M
except ImportError:
    print("[]"); sys.exit(0)
HOSTS = re.compile(r"https?://(?:www\.)?(?:luma\.com|lu\.ma|[\w-]+\.devpost\.com|partiful\.com/e|cerebralvalley\.ai/e|ethglobal\.com/events)/?[\w./-]{3,}", re.I)
days = sys.argv[1] if len(sys.argv) > 1 else "3"
Q = ('newer_than:%sd (hackathon OR buildathon OR fellowship OR residency OR "applications open" OR "apply by" OR from:luma-mail.com '
     'OR from:devpost.com OR from:mlh.io OR from:partiful.com) -in:sent' % days)
out = set()
for alias, email in M.resolve("both"):
    try:
        a = M.Account.get(alias, email)
        ids = [m["id"] for m in a.api(M.GMAIL + "/messages", {"q": Q, "maxResults": 25}).get("messages") or []]
        for m in a.batch_get(["/messages/%s?format=full" % i for i in ids]) if ids else []:
            for p in M._walk(m.get("payload") or {}):
                if p.get("mimeType", "").startswith("text/") and not p.get("filename"):
                    body = M._part_text(a, m["id"], p)
                    for u in HOSTS.findall(body + " " + urllib.parse.unquote(body)):
                        u = u.split("?")[0].rstrip(".,)/")
                        if not re.search(r"/(user|calendar|home|signin|settings|discover|create|pricing|app|ios|android|check-?in|unsubscribe)\b", u, re.I):
                            out.add(u)
    except M.MailError as e:
        print("mail %s: %s" % (alias, e), file=sys.stderr)
print(json.dumps(sorted(out)))
