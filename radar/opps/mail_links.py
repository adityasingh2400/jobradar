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

def campus():
    """Programs the CS department forwards to its undergraduate list: subject and first outside link, nothing else.
    Only that public list is read, by its sender address."""
    skip = re.compile(r"(ucsb\.edu|google\.com/(?:a|d/(?:forum|msgid|optout))|groups\.google|mailto:|unsubscribe|zoom\.us|linkedin\.com|instagram|facebook|twitter|//x\.com|w3\.org|\.(?:png|jpe?g|gif)\b)", re.I)
    want = re.compile(r"fellow|scholar|research|hackathon|hacks|residen|program|REU|opportunit|campus lead|applications?", re.I)
    a = M.Account.get("ucsb", dict(M.resolve("both"))["ucsb"])
    ids = [m["id"] for m in a.api(M.GMAIL + "/messages", {"q": "from:cs-undergrad@ucsb.edu newer_than:%sd" % days, "maxResults": 40}).get("messages") or []]
    found = []
    for m in a.batch_get(["/messages/%s?format=full" % i for i in ids]) if ids else []:
        head = {h["name"].lower(): h["value"] for h in (m.get("payload") or {}).get("headers") or []}
        name = re.sub(r"^\s*(\[[^\]]*\]\s*|(fwd?|re):\s*)+", "", head.get("subject", ""), flags=re.I).strip()
        if not want.search(name):
            continue
        text = " ".join(M._part_text(a, m["id"], p) for p in M._walk(m.get("payload") or {}) if p.get("mimeType") == "text/plain" and not p.get("filename"))
        links = [u.rstrip(".,)>*_") for u in re.findall(r"https?://[^\s<>\"']+", text)]
        links = [re.sub(r"^https://urldefense\.com/v3/__(.+?)__;.*$", r"\1", u) for u in links]  # the university's mail filter
        links = [u for u in links if not skip.search(u)]
        links.sort(key=lambda u: urllib.parse.urlparse(u).path in ("", "/"))  # a program's own page before a home page
        found.append({"id": m["id"], "name": name[:90], "url": links[0] if links else "", "at": int(m.get("internalDate") or 0)})
    print(json.dumps(found))

if "--campus" in sys.argv:
    try:
        campus()
    except (M.MailError, KeyError) as e:
        print("campus list: %s" % e, file=sys.stderr); sys.exit(1)
    sys.exit(0)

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
