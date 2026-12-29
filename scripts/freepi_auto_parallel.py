#!/usr/bin/env python3
"""Freepi auto-parallel: any freepi provider connection that is active but has
no dedicated residential proxy pool gets one assigned (distinct IP per account).
Runs via cron every 5 minutes. Idempotent.
v2: only assigns VERIFIED-ALIVE pools (real egress check) and clears dead
assignments so freepi never runs through a dead proxy again."""
import json, sqlite3, sys, datetime, subprocess, concurrent.futures

DB = "/home/ubuntu/.aries-router/db/data.sqlite"


def egress_ok(url, timeout=8):
    """Real end-to-end check: HTTPS through the proxy must return our egress IP."""
    proto, hp = url.split("://", 1)
    ip, port = hp.split(":")
    if "socks" in proto:
        fl = ["curl", "-s", "-m", str(timeout), "--socks5-hostname", f"{ip}:{port}", "https://api.ipify.org"]
    else:
        fl = ["curl", "-s", "-m", str(timeout), "-x", f"{proto}://{ip}:{port}", "https://api.ipify.org"]
    try:
        out = subprocess.run(fl, capture_output=True, text=True, timeout=timeout + 3).stdout.strip()
        return out and out != ip and out.count(".") == 3
    except Exception:
        return False


def main():
    db = sqlite3.connect(DB)
    db.execute("PRAGMA busy_timeout=20000")
    now = datetime.datetime.utcnow().isoformat() + "Z"

    conns = db.execute("SELECT id, name, isActive, data FROM providerConnections WHERE provider LIKE '%freepi%'").fetchall()

    # 1. heal: clear assignments whose pool is gone/inactive/dead
    pools = db.execute("SELECT id, data, isActive FROM proxyPools").fetchall()
    pool_alive = {}
    pool_meta = {}
    for pid, data, ia in pools:
        try:
            j = json.loads(data)
        except Exception:
            continue
        pool_meta[pid] = j
        pool_alive[pid] = (ia in (1, True, "1")) and bool(j.get("proxyUrl"))

    healed = 0
    for cid, name, ia, data in conns:
        d = {}
        try:
            d = json.loads(data) if data else {}
        except Exception:
            pass
        pid = d.get("proxyPoolId")
        curl = d.get("connectionProxyUrl")
        if (d.get("connectionProxyUrl") == "socks5://127.0.0.1:40000") or ((d.get("providerSpecificData") or {}).get("connectionProxyUrl") == "socks5://127.0.0.1:40000"):
            continue  # WARP-protected: keep as-is
        bad = False
        if pid and (pid not in pool_alive or not pool_alive[pid]):
            bad = True
        if curl and not egress_ok(curl):
            bad = True
        if bad:
            d["proxyPoolId"] = None
            d["connectionProxyUrl"] = None
            d["connectionProxyEnabled"] = False
            d["testStatus"] = "active"
            d["lastError"] = None
            d["errorCode"] = None
            d["consecutiveUseCount"] = 0
            d["backoffLevel"] = 0
            d["rateLimitedUntil"] = None
            db.execute("UPDATE providerConnections SET data=?, isActive=1, updatedAt=? WHERE id=?",
                       (json.dumps(d), now, cid))
            healed += 1
            print(f"healed {name}: dead/cleared proxy removed")
    db.commit()
    if healed:
        print(f"healed {healed} freepi conns with dead proxies")

    # 2. re-read pools that are actually alive (verify egress for candidates)
    def verify_pool(args):
        pid, j = args
        return (pid, j) if egress_ok(j.get("proxyUrl", "")) else None

    candidates = [(pid, pool_meta[pid]) for pid, alive in pool_alive.items()
                  if alive and (pool_meta[pid].get("latencyMs") or 9999) < 6000
                  and pool_meta[pid].get("isResidential") is True]
    verified = []
    if candidates:
        with concurrent.futures.ThreadPoolExecutor(10) as ex:
            verified = [r for r in ex.map(verify_pool, candidates) if r]
    if not verified:
        print("no verified-alive residential pools; skip assignment")
        return

    # 3. assign least-used verified pool to conns without one
    conns = db.execute("SELECT id, name, isActive, data FROM providerConnections WHERE provider LIKE '%freepi%'").fetchall()
    used = {}
    needs = []
    for cid, name, ia, data in conns:
        d = {}
        try:
            d = json.loads(data) if data else {}
        except Exception:
            pass
        pid = d.get("proxyPoolId")
        if pid:
            used[pid] = used.get(pid, 0) + 1
        elif not d.get("connectionProxyUrl"):
            needs.append((cid, name, d, ia))
    if not needs:
        print(f"all freepi conns assigned ({len(conns)} conns)")
        return

    verified.sort(key=lambda x: pool_meta[x[0]].get("latencyMs") or 9999)
    assigned = 0
    for cid, name, d, ia in needs:
        if (d.get("connectionProxyUrl") == "socks5://127.0.0.1:40000") or ((d.get("providerSpecificData") or {}).get("connectionProxyUrl") == "socks5://127.0.0.1:40000"):
            continue  # WARP-protected
        pick = min(verified, key=lambda p: used.get(p[0], 0))
        pid, j = pick
        d["connectionProxyEnabled"] = True
        d["proxyPoolId"] = pid
        d["connectionProxyUrl"] = None
        d["connectionNoProxy"] = "127.0.0.1,localhost,"
        d["testStatus"] = "active"
        d["lastError"] = None
        d["errorCode"] = None
        d["consecutiveUseCount"] = 0
        d["backoffLevel"] = 0
        d["rateLimitedUntil"] = None
        db.execute("UPDATE providerConnections SET data=?, isActive=1, updatedAt=? WHERE id=?",
                   (json.dumps(d), now, cid))
        used[pid] = used.get(pid, 0) + 1
        assigned += 1
        print(f"assigned {name} -> pool {pid} ({j.get('proxyUrl')}, {j.get('latencyMs')}ms) [verified]")
    db.commit()
    print(f"auto-assigned {assigned} new freepi account(s)")


if __name__ == "__main__":
    main()
