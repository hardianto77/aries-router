#!/usr/bin/env python3
"""Maintain >=15 live pure-residential 7-day proxies in proxyPools & residential_fresh_pool.json.

NEVER wipes user-added, bound, or harvested residential pools.
Verifies 2/2 HTTPS TLS + Dual-ASN pure-residential status, evicts dead/DC unbound rows,
and syncs residential_fresh_pool.json + resi_gw (:20189/reload).
"""
import fcntl
import json
import os
import random
import re
import socket
import sqlite3
import subprocess
import time
import urllib.parse
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone

DB_PATH = "/home/ubuntu/.aries-router/db/data.sqlite"
POOL_JSON = "/home/ubuntu/.aries-router/residential_fresh_pool.json"
ALIVE_FILE = "/home/ubuntu/resi-fresh-alive.txt"
VENICE_PROXIES_FILE = "/home/ubuntu/.aries-router/venice-proxies.txt"
ASN_CACHE_PATH = "/home/ubuntu/.aries-router/asn_cache.json"
COOLDOWN_PATH = "/home/ubuntu/.aries-router/harvest_cooldown.json"
LOCK_FILE = "/tmp/keep_free_proxies.lock"
TARGET_MIN = 50
TARGET_MAX = 200
SEVEN_DAY_SEC = 7 * 24 * 3600

LOCAL_SOURCES = [
    "/home/ubuntu/hunter_residential_fresh.txt",
    "/home/ubuntu/ghost_all_live.txt",
    "/home/ubuntu/ghost_resi_fresh.txt",
    "/home/ubuntu/resi100_verified.txt",
    "/home/ubuntu/fast_verified_pool.txt",
]

FEED_URLS = [
    ("http", "https://api.proxyscrape.com/v2/?request=displayproxies&protocol=https&timeout=10000&country=all&ssl=yes&anonymity=all"),
    ("socks5", "https://api.proxyscrape.com/v2/?request=displayproxies&protocol=socks5&timeout=10000&country=all"),
    ("http", "https://cdn.jsdelivr.net/gh/proxifly/free-proxy-list@main/proxies/protocols/https/data.txt"),
    ("socks5", "https://cdn.jsdelivr.net/gh/proxifly/free-proxy-list@main/proxies/protocols/socks5/data.txt"),
    ("socks5", "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks5.txt"),
    ("http", "https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/https.txt"),
    ("socks5", "https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/socks5.txt"),
    ("http", "https://raw.githubusercontent.com/roosterkid/openproxylist/main/HTTPS_RAW.txt"),
    ("socks5", "https://raw.githubusercontent.com/roosterkid/openproxylist/main/SOCKS5_RAW.txt"),
    ("http", "https://raw.githubusercontent.com/prxchk/proxy-list/main/http.txt"),
    ("socks5", "https://raw.githubusercontent.com/prxchk/proxy-list/main/socks5.txt"),
    ("http", "https://raw.githubusercontent.com/elliottophellia/yakumo/master/results/http/global/http_checked.txt"),
    ("socks5", "https://raw.githubusercontent.com/elliottophellia/yakumo/master/results/socks5/global/socks5_checked.txt"),
    ("http", "https://raw.githubusercontent.com/Zaeem20/FREE_PROXIES_LIST/master/https.txt"),
    ("socks5", "https://raw.githubusercontent.com/Zaeem20/FREE_PROXIES_LIST/master/socks5.txt"),
    ("http", "https://raw.githubusercontent.com/komutan234/Proxy-List-Free/main/proxies/http.txt"),
    ("socks5", "https://raw.githubusercontent.com/komutan234/Proxy-List-Free/main/proxies/socks5.txt"),
]

FORBIDDEN_HOSTS = {
    "127.0.0.1", "localhost", "0.0.0.0", "43.163.99.76",
    "4.144.146.21", "34.43.46.91", "103.237.102.191", "80.65.211.149",
    "pt1.cactussstp.com", "bul2.stealthtunnel.net", "pg.stealthtunnel.net",
    "de-fra.pvdata.host", "nl-ams.pvdata.host",
}

DC_KEYWORDS = (
    "amazon", "amazonaws", "aws", "google", "googleusercontent", "microsoft", "azure",
    "alibaba", "aliyun", "oracle", "tencent", "digitalocean", "linode", "akamai",
    "hetzner", "ovh", "choopa", "vultr", "cloudflare", "fastly", "contabo", "leaseweb",
    "m247", "hostinger", "godaddy", "scaleway", "hosting", "datacenter", "data center",
    "dedicated", "colocation", "cogent", "zenlayer", "ucloud", "rackspace", "softlayer",
    "psychz", "hostkey", "quadranet", "estnoc", "realcloud", "serverius", "fdcservers",
    "frantech", "buyvm", "datapacket", "gcore", "kamatera", "ionos", "strato", "upcloud",
    "worldstream", "nforce", "xtom", "sharktech", "colocrossing", "reliablesite", "gthost",
    "ctrls", "selectel", "oneprovider", "ipxo", "datawagon", "zscaler", "stealthtunnel",
    "floppydata", "pvdata", "mullvad", "nordvpn", "protonvpn", "surfshark", "expressvpn",
    "datacamp", "cdn77", "netcup", "huawei", "tor exit", "emerald onion", "calyx",
    "quintex", "brightdata", "oxylabs", "smartproxy", "iproyal", "proxyrack", "luminati",
)
DC_WORD_RE = re.compile(r"\b(aws|ovh|vps|vpn|tor|cdn|colo|cloud|server|servers|proxy|warp|dedi|hosted|wholesale|transit|backbone|your-server)\b", re.I)
EDU_RE = re.compile(r"(\buniversity\b|\bcollege\b|\bschool\b|\beducational\b|\bacademi\b|\buniversitas\b|\bcampus\b|\.edu\b|\.ac\.[a-z]{2}\b)", re.I)
BLOCKED_COUNTRY_CODES = {"IR", "RU", "BY", "KP", "SY", "CU", "SD", "SS", "AF", "VE", "MM"}


def is_public_ip(ip: str) -> bool:
    try:
        parts = [int(x) for x in ip.strip().split(".")]
    except Exception:
        return False
    if len(parts) != 4 or any(p < 0 or p > 255 for p in parts):
        return False
    a, b = parts[0], parts[1]
    if a in (0, 10, 127) or a >= 224:
        return False
    if a == 172 and 16 <= b <= 31:
        return False
    if a == 192 and b == 168:
        return False
    if a == 169 and b == 254:
        return False
    if a == 100 and 64 <= b <= 127:
        return False
    if a == 1 and b in (0, 1):
        return False
    if a == 8 and b in (8, 4):
        return False
    return True


def is_forbidden_url(url: str) -> bool:
    try:
        u = urllib.parse.urlparse(url)
        h = (u.hostname or "").lower()
        if not h or h in FORBIDDEN_HOSTS:
            return True
        if h.endswith((".pvdata.host", ".stealthtunnel.net", ".floppydata.com")) or EDU_RE.search(h):
            return True
        if re.match(r"^\d{1,3}(\.\d{1,3}){3}$", h) and not is_public_ip(h):
            return True
        return False
    except Exception:
        return True


def normalize_proxy(line: str, default_scheme: str = "http") -> str | None:
    s = (line or "").strip().split()[0] if (line or "").strip() else ""
    if not s or s.startswith("#") or s.lower().startswith("socks4://"):
        return None
    if "://" not in s:
        if re.match(r"^[A-Za-z0-9.\-]+:\d{2,5}$", s):
            s = f"{default_scheme}://{s}"
        else:
            return None
    if not s.startswith(("http://", "https://", "socks5://", "socks5h://")):
        return None
    s = s.replace("socks5h://", "socks5://", 1).rstrip("/")
    if is_forbidden_url(s):
        return None
    return s


def tcp_ok(proxy_url: str, timeout: float = 2.0) -> bool:
    try:
        u = urllib.parse.urlparse(proxy_url)
        if not u.hostname or not u.port:
            return False
        with socket.create_connection((u.hostname, int(u.port)), timeout=timeout):
            return True
    except Exception:
        return False


def probe_once(proxy_url: str, endpoint: str, timeout: int = 7) -> tuple[bool, int, str | None, str | None, int]:
    t0 = time.time()
    try:
        proc = subprocess.run(
            ["curl", "-s", "-w", "\nHTTP_STATUS:%{http_code}", "-m", str(timeout), "-x", proxy_url, endpoint],
            capture_output=True, text=True, timeout=timeout + 2,
        )
        lat = int((time.time() - t0) * 1000)
        if proc.returncode != 0:
            return False, lat, None, None, 0
        body, _, status_part = proc.stdout.rpartition("HTTP_STATUS:")
        code = int(status_part.strip() or 0)
        if code in (402, 407, 429) or code < 200 or code >= 400:
            return False, lat, None, None, code
        ip = None
        loc = None
        for ln in body.splitlines():
            if "=" in ln:
                k, _, v = ln.partition("=")
                if k.strip() == "ip":
                    ip = v.strip()
                elif k.strip() == "loc":
                    loc = v.strip()
        if not ip:
            m = re.search(r"\b(\d{1,3}(?:\.\d{1,3}){3})\b", body)
            if m:
                ip = m.group(1)
        if not ip or not is_public_ip(ip) or ip == "43.163.99.76":
            return False, lat, None, None, code
        return True, lat, ip, loc, code
    except Exception:
        return False, int((time.time() - t0) * 1000), None, None, 0


def probe_two_pass(proxy_url: str) -> dict | None:
    if not tcp_ok(proxy_url, 2.0):
        return None
    ok1, lat1, ip1, loc1, code1 = probe_once(proxy_url, "https://1.1.1.1/cdn-cgi/trace", 7)
    if not ok1 and code1 not in (402, 407, 429):
        ok1, lat1, ip1, loc1, code1 = probe_once(proxy_url, "https://api.ipify.org", 7)
    if not ok1:
        return None
    ok2, lat2, ip2, loc2, _ = probe_once(proxy_url, "https://checkip.amazonaws.com", 7)
    if not ok2 or ip1 != ip2:
        return None
    avg_lat = int((lat1 + lat2) / 2)
    if avg_lat > 5000:
        return None
    if (loc1 or "").upper() in BLOCKED_COUNTRY_CODES or (loc2 or "").upper() in BLOCKED_COUNTRY_CODES:
        return None
    try:
        ai_proc = subprocess.run(
            ["curl", "-s", "-o", "/dev/null", "-w", "%{http_code}", "-m", "5", "-x", proxy_url, "https://opencode.ai/zen/v1/models"],
            capture_output=True, text=True, timeout=7,
        )
        ai_code = int((ai_proc.stdout or "0").strip() or 0)
        if ai_code == 0 or ai_code in (402, 403, 407) or ai_code >= 500:
            return None
    except Exception:
        return None
    try:
        host = urllib.parse.urlparse(proxy_url).hostname or ""
        ingress_ip = host if is_public_ip(host) else socket.gethostbyname(host)
    except Exception:
        ingress_ip = ip1
    return {
        "proxyUrl": proxy_url,
        "latencyMs": avg_lat,
        "jitterMs": abs(lat1 - lat2),
        "egressIp": ip1,
        "ingressIp": ingress_ip,
        "loc": loc1 or loc2 or "XX",
    }


def load_asn_cache() -> dict:
    try:
        if os.path.exists(ASN_CACHE_PATH):
            return json.load(open(ASN_CACHE_PATH))
    except Exception:
        pass
    return {}


def save_asn_cache(cache: dict):
    try:
        if len(cache) > 5000:
            keys = list(cache.keys())[-5000:]
            cache = {k: cache[k] for k in keys}
        with open(ASN_CACHE_PATH, "w") as f:
            json.dump(cache, f)
    except Exception:
        pass


def lookup_asn_batch(ips: list[str], cache: dict) -> dict:
    missing = [ip for ip in set(ips) if ip and is_public_ip(ip) and ip not in cache]
    updated = False
    for i in range(0, len(missing), 90):
        chunk = missing[i:i + 90]
        try:
            req = urllib.request.Request(
                "http://ip-api.com/batch?fields=query,status,country,countryCode,city,isp,org,as,asname,reverse,hosting,proxy,mobile",
                data=json.dumps(chunk).encode(),
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req, timeout=6) as resp:
                rows = json.loads(resp.read().decode())
            for row in rows:
                if isinstance(row, dict) and row.get("status") == "success" and row.get("query"):
                    cache[row["query"]] = row
                    updated = True
        except Exception:
            break
    for ip in missing:
        if ip in cache:
            continue
        try:
            with urllib.request.urlopen(urllib.request.Request(f"https://ipwho.is/{ip}", headers={"User-Agent": "AriesRouter/1.0"}), timeout=4) as resp:
                d = json.loads(resp.read().decode())
            if d.get("success") is not False and d.get("connection"):
                conn = d["connection"]
                sec = d.get("security") or {}
                cache[ip] = {
                    "query": ip, "status": "success",
                    "country": d.get("country"), "countryCode": d.get("country_code"),
                    "city": d.get("city"), "isp": conn.get("isp") or conn.get("org"),
                    "org": conn.get("org") or conn.get("isp"),
                    "as": f"AS{conn.get('asn')} {conn.get('org', '')}".strip() if conn.get("asn") else None,
                    "domain": conn.get("domain"),
                    "hosting": d.get("type") == "hosting" or bool(sec.get("hosting")),
                    "proxy": bool(sec.get("proxy")),
                    "security_vpn": bool(sec.get("vpn")), "security_tor": bool(sec.get("tor")),
                    "mobile": False,
                }
                updated = True
        except Exception:
            pass
    if updated:
        save_asn_cache(cache)
    return cache


def is_pure_residential(info: dict | None) -> tuple[bool, str]:
    if not info or not (info.get("isp") or info.get("as") or info.get("org")):
        return False, "unverified"
    if info.get("hosting") or info.get("security_vpn") or info.get("security_tor"):
        return False, "datacenter"
    comb = " ".join(str(info.get(k) or "") for k in ("isp", "org", "as", "asname", "reverse", "domain")).lower()
    if (info.get("countryCode") or "").upper() in BLOCKED_COUNTRY_CODES:
        return False, "blocked_region"
    if EDU_RE.search(comb) or any(kw in comb for kw in DC_KEYWORDS) or DC_WORD_RE.search(comb):
        return False, "datacenter"
    return True, ("mobile" if info.get("mobile") else "residential")


def gather_candidates(exclude: set[str]) -> list[str]:
    out = []
    seen = set(exclude)
    for path in LOCAL_SOURCES:
        if not os.path.exists(path):
            continue
        try:
            with open(path, "r", encoding="utf-8", errors="ignore") as f:
                for i, line in enumerate(f):
                    if i >= 400:
                        break
                    u = normalize_proxy(line)
                    if u and u not in seen:
                        seen.add(u)
                        out.append(u)
        except Exception:
            continue
    for scheme, url in FEED_URLS:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=8) as resp:
                text = resp.read(250_000).decode("utf-8", errors="ignore")
            added = 0
            for line in text.splitlines():
                u = normalize_proxy(line, scheme)
                if u and u not in seen:
                    seen.add(u)
                    out.append(u)
                    added += 1
                    if added >= 400:
                        break
        except Exception:
            continue
    return out


def main():
    lock_fd = open(LOCK_FILE, "w")
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        print("Already running, exiting")
        return

    asn_cache = load_asn_cache()
    now_dt = datetime.now(timezone.utc)
    now_iso = now_dt.strftime("%Y-%m-%dT%H:%M:%SZ")

    conn = sqlite3.connect(DB_PATH, timeout=30.0)
    conn.row_factory = sqlite3.Row
    bound_ids = set()
    for r in conn.execute("SELECT data FROM providerConnections").fetchall():
        try:
            pid = (json.loads(r["data"] or "{}").get("providerSpecificData") or {}).get("proxyPoolId")
            if pid:
                bound_ids.add(pid)
        except Exception:
            pass

    rows = conn.execute("SELECT id, isActive, testStatus, data, createdAt FROM proxyPools").fetchall()
    existing = []
    existing_urls = set()
    for r in rows:
        try:
            d = json.loads(r["data"] or "{}")
        except Exception:
            d = {}
        u = d.get("proxyUrl")
        if u:
            existing_urls.add(u)
        existing.append({"id": r["id"], "data": d, "createdAt": r["createdAt"], "url": u})

    non_pinned = [x for x in existing if x["id"] != "warp-local-40000" and x["url"]]
    probe_results = {}
    with ThreadPoolExecutor(max_workers=16) as ex:
        futs = {ex.submit(probe_two_pass, x["url"]): x["id"] for x in non_pinned}
        for fut in as_completed(futs):
            pid = futs[fut]
            try:
                probe_results[pid] = fut.result()
            except Exception:
                probe_results[pid] = None

    all_ips = []
    for res in probe_results.values():
        if res:
            all_ips.extend([res["ingressIp"], res["egressIp"]])
    lookup_asn_batch(all_ips, asn_cache)

    active_resi_count = 0
    seen_egress = set()
    delete_ids = []
    updates = []

    for x in non_pinned:
        pid = x["id"]
        d = x["data"]
        is_bound = pid in bound_ids
        res = probe_results.get(pid)
        if not res:
            fails = int(d.get("consecutiveFailures") or 0) + 1
            if not is_bound and (fails >= 3 or pid.startswith("fp-")):
                delete_ids.append(pid)
            else:
                d.update({"isActive": False, "testStatus": "error", "consecutiveFailures": fails, "lastError": "2-pass probe failed", "lastTestedAt": now_iso})
                updates.append((0, "error", json.dumps(d), now_iso, pid))
            continue

        in_ok, _ = is_pure_residential(asn_cache.get(res["ingressIp"]))
        eg_ok, net_cls = is_pure_residential(asn_cache.get(res["egressIp"]))
        eg_info = asn_cache.get(res["egressIp"]) or {}

        if not (in_ok and eg_ok):
            if not is_bound:
                delete_ids.append(pid)
            else:
                d.update({"isActive": False, "testStatus": "datacenter_blocked", "isResidential": False, "ipType": "datacenter", "lastError": "Non-residential ASN", "lastTestedAt": now_iso})
                updates.append((0, "datacenter_blocked", json.dumps(d), now_iso, pid))
            continue

        seen_egress.add(res["egressIp"])
        active_resi_count += 1
        first_at = d.get("firstVerifiedAt") or x["createdAt"] or now_iso
        exp_at = d.get("expiresAt") or (now_dt + timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ")
        cc = eg_info.get("countryCode") or res["loc"] or "XX"
        d.update({
            "isActive": True,
            "testStatus": "active",
            "lastError": None,
            "consecutiveFailures": 0,
            "consecutiveOk": int(d.get("consecutiveOk") or 0) + 1,
            "ingressIp": res["ingressIp"],
            "egressIp": res["egressIp"],
            "loc": cc,
            "country": eg_info.get("country"),
            "countryCode": cc,
            "city": eg_info.get("city"),
            "isp": (eg_info.get("isp") or "Residential")[:48],
            "asn": eg_info.get("as"),
            "networkClass": net_cls,
            "ipType": "residential",
            "isResidential": True,
            "latencyMs": res["latencyMs"],
            "jitterMs": res["jitterMs"],
            "firstVerifiedAt": first_at,
            "expiresAt": exp_at,
            "lastTestedAt": now_iso,
        })
        updates.append((1, "active", json.dumps(d), now_iso, pid))

    new_rows = []
    if active_resi_count < TARGET_MIN:
        cands = gather_candidates(existing_urls)
        passed = []
        with ThreadPoolExecutor(max_workers=35) as ex:
            random.shuffle(cands)
            futs = [ex.submit(probe_two_pass, u) for u in cands[:2500]]
            for fut in as_completed(futs):
                r = fut.result()
                if r and r["egressIp"] not in seen_egress:
                    passed.append(r)
                    if len(passed) >= (TARGET_MAX - active_resi_count) * 3:
                        break
        lookup_asn_batch([ip for r in passed for ip in (r["ingressIp"], r["egressIp"])], asn_cache)
        exp_iso = (now_dt + timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ")
        for r in sorted(passed, key=lambda z: z["latencyMs"]):
            if active_resi_count >= TARGET_MIN:
                break
            if r["egressIp"] in seen_egress:
                continue
            in_ok, _ = is_pure_residential(asn_cache.get(r["ingressIp"]))
            eg_ok, net_cls = is_pure_residential(asn_cache.get(r["egressIp"]))
            if not (in_ok and eg_ok):
                continue
            seen_egress.add(r["egressIp"])
            eg_info = asn_cache.get(r["egressIp"]) or {}
            cc = eg_info.get("countryCode") or r["loc"] or "XX"
            pid = str(uuid.uuid4())
            pdata = {
                "id": pid,
                "name": f"Resi-{r['egressIp']} [{cc}]",
                "proxyUrl": r["proxyUrl"],
                "type": "socks5" if r["proxyUrl"].startswith("socks5") else "http",
                "strictProxy": True,
                "noProxy": "127.0.0.1,localhost",
                "ingressIp": r["ingressIp"],
                "egressIp": r["egressIp"],
                "loc": cc,
                "country": eg_info.get("country"),
                "countryCode": cc,
                "city": eg_info.get("city"),
                "isp": (eg_info.get("isp") or "Residential")[:48],
                "asn": eg_info.get("as"),
                "networkClass": net_cls,
                "ipType": "residential",
                "isResidential": True,
                "proxyFlagged": False,
                "latencyMs": r["latencyMs"],
                "jitterMs": r["jitterMs"],
                "consecutiveOk": 2,
                "consecutiveFailures": 0,
                "stabilityPct": 100,
                "isActive": True,
                "testStatus": "active",
                "lastError": None,
                "firstVerifiedAt": now_iso,
                "expiresAt": exp_iso,
                "lastTestedAt": now_iso,
                "harvestedBy": "proxy-harvest",
            }
            new_rows.append((pid, 1, "active", json.dumps(pdata), now_iso, now_iso))
            active_resi_count += 1

    cur = conn.cursor()
    cur.execute("BEGIN IMMEDIATE")
    if delete_ids:
        cur.executemany("DELETE FROM proxyPools WHERE id = ?", [(i,) for i in delete_ids])
    if updates:
        cur.executemany("UPDATE proxyPools SET isActive=?, testStatus=?, data=?, updatedAt=? WHERE id=?", updates)
    if new_rows:
        cur.executemany("INSERT INTO proxyPools (id, isActive, testStatus, data, createdAt, updatedAt) VALUES (?,?,?,?,?,?)", new_rows)
    conn.commit()

    # Sync residential_fresh_pool.json & resi-fresh-alive.txt & venice-proxies.txt
    final_rows = conn.execute("SELECT id, isActive, testStatus, data FROM proxyPools WHERE id != 'warp-local-40000' AND isActive = 1 AND testStatus = 'active'").fetchall()
    conn.close()

    nodes = []
    for r in final_rows:
        try:
            d = json.loads(r["data"] or "{}")
        except Exception:
            continue
        if d.get("isResidential") is True and d.get("ipType") != "datacenter" and d.get("proxyUrl"):
            nodes.append({
                "url": d["proxyUrl"],
                "ingressIp": d.get("ingressIp") or d.get("egressIp"),
                "egressIp": d.get("egressIp"),
                "latencyMs": d.get("latencyMs") or 500,
                "jitterMs": d.get("jitterMs") or 0,
                "country": d.get("country"),
                "countryCode": d.get("countryCode") or d.get("loc"),
                "isp": d.get("isp"),
                "asn": d.get("asn"),
                "networkClass": d.get("networkClass") or "residential",
                "isResidential": True,
                "verifiedAt": d.get("lastTestedAt") or now_iso,
            })
    nodes.sort(key=lambda n: n["latencyMs"])
    with open(POOL_JSON, "w") as f:
        json.dump({"updatedAt": now_iso, "count": len(nodes), "nodes": nodes}, f, indent=2)
    with open(ALIVE_FILE, "w") as f:
        f.write("\n".join(["socks5://127.0.0.1:40000"] + [n["url"] for n in nodes]) + "\n")
    with open(VENICE_PROXIES_FILE, "w") as f:
        f.write("\n".join([n["url"] for n in nodes]) + ("\n" if nodes else ""))

    try:
        req = urllib.request.Request("http://127.0.0.1:20189/reload", data=b"{}", method="POST")
        urllib.request.urlopen(req, timeout=2).read()
    except Exception:
        pass

    print(f"[{now_iso}] Keep-alive complete: deleted={len(delete_ids)} updated={len(updates)} added={len(new_rows)} active_resi={len(nodes)}")


if __name__ == "__main__":
    main()
