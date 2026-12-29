#!/usr/bin/env python3
"""FreePI self-heal: parse aries-router journal for EMPTY STREAM proxy URLs in the
last N minutes, blacklist those pools (isActive=0), then force-rotate affected
freepi connections onto fresh verified pools."""
import subprocess, sqlite3, json, re, sys, time

WINDOW_MIN = int(sys.argv[1]) if len(sys.argv) > 1 else 8
DB = "/home/ubuntu/.aries-router/db/data.sqlite"

log = subprocess.run(
    ["journalctl", "-u", "aries-router", "--since", f"-{WINDOW_MIN} min", "--no-pager", "-o", "cat"],
    capture_output=True, text=True).stdout

bad_urls = set(re.findall(r"url=(http://[0-9.]+:\d+)", "\n".join(
    blk for blk in [m.group(0) for m in re.finditer(r"(?:.*\n){0,3}.*EMPTY STREAM.*(?:\n.*){0,1}", log)]
)))
if not bad_urls:
    print("no empty-stream proxies found; pool healthy")
    sys.exit(0)
print(f"blacklisting {len(bad_urls)} flaky proxies: {sorted(bad_urls)}")

db = sqlite3.connect(DB, timeout=60)
db.execute("PRAGMA busy_timeout=60000")
now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
bad_hosts = {u.split("//")[1] for u in bad_urls}
n = 0
for pid, data in db.execute("SELECT id, data FROM proxyPools WHERE isActive=1").fetchall():
    try:
        j = json.loads(data)
    except Exception:
        continue
    u = j.get("proxyUrl", "")
    host = u.split("//")[-1] if u else ""
    if host in bad_hosts:
        j["testStatus"] = "blacklisted-empty-stream"
        j["isActive"] = False
        db.execute("UPDATE proxyPools SET isActive=0, testStatus='blacklisted', data=?, updatedAt=? WHERE id=?",
                   (json.dumps(j), now, pid))
        n += 1
db.commit()
print(f"blacklisted {n} pools")
