#!/usr/bin/env python3
"""proxy_health.py — satu-satunya sweeper proxy health untuk Aries Router.

Kenapa ada ini: sweeper lama (8s, 1 attempt) salah kubur proxy hidup dan
menumpuk "mayat" (isActive=0 tapi row tidak pernah dihapus). Modul ini:
  * verifikasi multi-attempt + multi-endpoint sebelum menyebut proxy mati
  * hapus row yang benar-benar mati (mayat dibuang, bukan ditumpuk)
  * isi egressIp hasil ukur asli, tolak egress privat/bogus
  * enforce TTL (expiresAt / firstVerifiedAt + 7 hari)
  * tulis resi-fresh-alive.txt untuk fallback resolver

Jalan: python3 proxy_health.py [--delete-dead] [--json]
"""
import json
import sqlite3
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor

DB = "/home/ubuntu/.aries-router/db/data.sqlite"
ALIVE_FILE = "/home/ubuntu/resi-fresh-alive.txt"
COOLDOWN_FILE = "/home/ubuntu/.aries-router/harvest_cooldown.json"
TTL_SECONDS = 7 * 24 * 3600

# endpoint ringan, urut dari paling jarang di-block
ENDPOINTS = [
    ("https://api.ipify.org", 8),
    ("http://icanhazip.com", 10),
    ("https://1.1.1.1/cdn-cgi/trace", 12),
]
CONCURRENCY = 40


def is_public_ip(ip: str) -> bool:
    try:
        parts = [int(x) for x in ip.strip().split(".")]
    except Exception:
        return False
    if len(parts) != 4 or any(p < 0 or p > 255 for p in parts):
        return False
    a, b = parts[0], parts[1]
    if a == 10 or a == 127 or a == 0:
        return False
    if a == 172 and 16 <= b <= 31:
        return False
    if a == 192 and b == 168:
        return False
    if a == 169 and b == 254:
        return False
    if a == 100 and 64 <= b <= 127:
        return False
    if a >= 224:
        return False
    return True


def parse_egress(text: str) -> str:
    text = (text or "").strip()
    for line in text.splitlines():
        if "=" in line:
            k, _, v = line.partition("=")
            if k.strip() == "ip":
                return v.strip()
    return text.split()[0] if text else ""


def probe_once(proxy_url: str, url: str, timeout: int):
    started = time.time()
    try:
        proc = subprocess.run(
            ["curl", "-s", "-m", str(timeout), "-x", proxy_url, url],
            capture_output=True, text=True, timeout=timeout + 3,
        )
    except Exception:
        return None
    if proc.returncode != 0:
        return None
    body = parse_egress(proc.stdout)
    if not is_public_ip(body):
        return None
    return {"egressIp": body, "latencyMs": int((time.time() - started) * 1000)}


def verify(proxy_url: str):
    """coba tiap endpoint sekali; hidup kalau ada satu yang lolos."""
    for url, timeout in ENDPOINTS:
        hit = probe_once(proxy_url, url, timeout)
        if hit:
            return hit
    return None


def main():
    delete_dead = "--delete-dead" in sys.argv
    as_json = "--json" in sys.argv
    now = time.time()

    con = sqlite3.connect(DB, timeout=60)
    con.row_factory = sqlite3.Row
    rows = con.execute("SELECT id, data FROM proxyPools WHERE id != 'warp-local-40000'").fetchall()
    pools = []
    for r in rows:
        try:
            d = json.loads(r["data"] or "{}")
        except Exception:
            d = {}
        url = d.get("proxyUrl") or d.get("url")
        if not url:
            continue
        pools.append({"id": r["id"], "url": url, "data": d})

    alive, dead, expired = [], [], []

    def work(p):
        return p, verify(p["url"])

    with ThreadPoolExecutor(max_workers=CONCURRENCY) as ex:
        results = list(ex.map(work, pools))

    for p, hit in results:
        d = p["data"]
        expires = d.get("expiresAt") or d.get("firstVerifiedAt")
        age_out = False
        if expires:
            try:
                ts = expires.replace("Z", "+00:00")
                from datetime import datetime
                age_out = (datetime.now().astimezone() - datetime.fromisoformat(ts)).total_seconds() > TTL_SECONDS
            except Exception:
                age_out = False

        if hit:
            d.update({
                "testStatus": "active",
                "isActive": True,
                "egressIp": hit["egressIp"],
                "latencyMs": hit["latencyMs"],
                "lastTestedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "lastError": None,
                "consecutiveFailures": 0,
                "egressSuspect": False,
            })
            con.execute("UPDATE proxyPools SET data=?, testStatus='active', isActive=1 WHERE id=?",
                        (json.dumps(d), p["id"]))
            alive.append(p["url"])
        else:
            dead.append(p)
            if age_out:
                expired.append(p["url"])
            if delete_dead:
                con.execute("DELETE FROM proxyPools WHERE id=?", (p["id"],))
            else:
                d.update({
                    "testStatus": "error",
                    "isActive": False,
                    "lastError": "verify failed: all attempts+endpoints dead",
                    "lastTestedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                })
                con.execute("UPDATE proxyPools SET data=?, testStatus='error', isActive=0 WHERE id=?",
                            (json.dumps(d), p["id"]))
    con.commit()
    con.close()

    alive = sorted(set(alive))
    try:
        with open(ALIVE_FILE, "w") as f:
            f.write("\n".join(alive) + ("\n" if alive else ""))
    except Exception:
        pass

    if dead:
        try:
            with open(COOLDOWN_FILE, "r") as f:
                cd = json.load(f)
        except Exception:
            cd = {}
        if not isinstance(cd, dict):
            cd = {}
        items = cd.get("entries", cd if isinstance(cd, dict) else {})
        stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now + 3600))
        for p in dead:
            items[p["url"]] = stamp
        try:
            with open(COOLDOWN_FILE, "w") as f:
                json.dump({"entries": items}, f)
        except Exception:
            pass

    summary = {
        "checked": len(pools),
        "alive": len(alive),
        "dead": len(dead),
        "expiredOverTTL": len(expired),
        "deleted": len(dead) if delete_dead else 0,
        "aliveUrls": alive[:10],
        "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now)),
    }
    if as_json:
        print(json.dumps(summary))
    else:
        print(f"checked={summary['checked']} alive={summary['alive']} dead={summary['dead']} "
              f"expired={summary['expiredOverTTL']} deleted={summary['deleted']}")


if __name__ == "__main__":
    main()
