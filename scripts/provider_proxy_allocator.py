#!/usr/bin/env python3
"""Provider-aware residential proxy allocator for aries-router (9router).

Why this exists
---------------
refresh_fresh_residential.py binds proxies with a blind per-connection round
robin: every provider's 78 connections cycle the same 22 endpoints. Result:
one residential exit serves ~80 accounts, two providers share the same exit,
and every 5-minute refresh re-rotates live sessions (cookie/IP bound -> 503).

This tool makes the distribution *accurate* and *valid*:
  1. Pool  = verified residential endpoints only (pool JSON + DB proxyPools),
             deduped by host:port so different creds on one exit do not
             masquerade as separate capacity.
  2. Probe = per (proxy, provider-host) functional check through the tunnel:
             TLS CONNECT to the provider's real baseUrl host. 407/403/429/451/
             5xx/timeout = invalid FOR THAT PROVIDER (so a Cloudflare-blocked
             exit is never handed to z.ai).
  3. Sticky = egress IP sampled twice; non-sticky exits get lower capacity
             because providers bind sessions to the exit IP.
  4. Allocation = weighted, per-provider buckets with isolation while the pool
             allows it, capacity caps per exit, stable mappings (healthy
             bindings are never re-rotated).
  5. Apply = single transaction + DB backup + audit JSON + optional restart.

Usage
  python3 provider_proxy_allocator.py --report        # plan only, no writes
  python3 provider_proxy_allocator.py --apply         # write bindings
  python3 provider_proxy_allocator.py --apply --restart
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime
import json
import math
import os
import re
import shutil
import sqlite3
import statistics
import subprocess
import sys
import time
import urllib.parse
import uuid

DB_PATH = "/home/ubuntu/.aries-router/db/data.sqlite"
POOL_JSON = "/home/ubuntu/.aries-router/residential_fresh_pool.json"
STATE_PATH = "/home/ubuntu/.aries-router/provider_proxy_map.json"
LOG_PATH = "/home/ubuntu/.aries-router/provider_proxy_allocator.log"

RESI_GW_URL = "http://127.0.0.1:20188"
MAX_LATENCY_MS = 2500.0
PROBE_TIMEOUT_S = 9.0
ACCEPT_CODES = {200, 201, 204, 301, 302, 307, 308, 400, 401, 404, 405, 415, 422}
BLOCK_CODES = {403, 407, 429, 451}

LOCAL_PROVIDERS = {
    "local-device", "searxng", "edge-tts", "google-tts", "devin-cli", "opencode",
    "openai-compatible-chat-openhop", "openai-compatible-chat-kilo", "coqui",
    "tortoise", "nous",
}
HEDGED_GATEWAY_PROVIDERS = {
    "openai-compatible-chat-9740f686-c63d-4c73-9802-d7653278f09c",
    "freepi",
}
# Providers whose connections carry no baseUrl in providerSpecificData.
PROVIDER_HOST_OVERRIDES = {
    "glm": "https://api.z.ai",
    "gemini-jio-farm": "https://generativelanguage.googleapis.com",
    "antigravity": "https://cloudcode-pa.googleapis.com",
    "mimocode": "https://api.mimo.ai",
    "codebuddy-intl": "https://api.codebuddy.ai",
    "jetbrains": "https://api.jetbrains.ai",
    "deepseek-web": "https://chat.deepseek.com",
    "ovh": "https://api.ovh.com",
}


def now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")


def log(msg: str) -> None:
    line = f"[{time.strftime('%H:%M:%S')}] {msg}"
    print(line, flush=True)
    try:
        with open(LOG_PATH, "a") as fh:
            fh.write(f"{now_iso()} {msg}\n")
    except Exception:
        pass


def endpoint_key(url: str) -> str:
    p = urllib.parse.urlparse(url)
    return f"{(p.hostname or '').lower()}:{p.port or 0}"


# ---------------------------------------------------------------- pool loading
def load_pool() -> list[dict]:
    out: dict[str, dict] = {}

    def push(url: str, lat, sticky_hint, meta: dict):
        if not url:
            return
        key = endpoint_key(url)
        if not key or key == ":0":
            return
        rec = {
            "url": url,
            "key": key,
            "latencyMs": float(lat) if lat is not None else None,
            "sticky": sticky_hint,
            **meta,
        }
        cur = out.get(key)
        if cur is None:
            out[key] = rec
            return
        # prefer the sticky / lower-latency credential for the same exit
        better = (rec["sticky"] is True and cur["sticky"] is not True) or (
            (rec["sticky"] == cur["sticky"])
            and (rec["latencyMs"] or 9e9) < (cur["latencyMs"] or 9e9)
        )
        if better:
            out[key] = rec

    if os.path.exists(POOL_JSON):
        try:
            nodes = json.load(open(POOL_JSON)).get("nodes") or []
        except Exception:
            nodes = []
        for n in nodes:
            url = n.get("url")
            if not url or n.get("proxyFlagged") is True:
                continue
            if n.get("ipType") == "datacenter" or n.get("isResidential") is False:
                continue
            lat = n.get("latencyMs")
            if lat is not None and float(lat) > MAX_LATENCY_MS:
                continue
            push(url, lat, True if n.get("sourceKind") == "credentialed_isp" else None,
                 {"origin": "pool_json", "isp": n.get("isp"), "cc": n.get("countryCode")})

    if os.path.exists(DB_PATH):
        try:
            con = sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True, timeout=10)
            rows = con.execute("SELECT id, isActive, testStatus, data FROM proxyPools").fetchall()
            con.close()
        except Exception:
            rows = []
        for pid, act, st, raw in rows:
            try:
                d = json.loads(raw) if raw else {}
            except Exception:
                continue
            url = str(d.get("proxyUrl") or "").strip()
            if not url or re.search(r"127\.0\.0\.1:(20188|20189|8118)", url):
                continue
            if d.get("isResidential") is False or d.get("ipType") == "datacenter":
                continue
            if d.get("proxyFlagged") is True:
                continue
            if act != 1 and st not in ("active", "degraded"):
                continue
            lat = d.get("latencyMs")
            if lat is not None and float(lat) > MAX_LATENCY_MS:
                continue
            push(url, lat, None, {"origin": "db_pool", "poolId": pid})

    pool = sorted(out.values(), key=lambda r: (r["latencyMs"] or 9e9))
    return pool


# ------------------------------------------------------------------- providers
def load_providers(include_gateway: bool) -> dict[str, dict]:
    con = sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True, timeout=10)
    rows = con.execute("SELECT id, provider, data FROM providerConnections WHERE isActive=1").fetchall()
    con.close()

    provs: dict[str, dict] = {}
    for cid, prov, raw in rows:
        if prov in LOCAL_PROVIDERS:
            continue
        if prov in HEDGED_GATEWAY_PROVIDERS and not include_gateway:
            continue
        try:
            d = json.loads(raw) if raw else {}
        except Exception:
            continue
        psd = d.get("providerSpecificData") or {}
        base = str(psd.get("baseUrl") or d.get("baseUrl") or "").strip()
        p = provs.setdefault(prov, {"conns": [], "hosts": {}, "baseUrl": ""})
        if base:
            p["baseUrl"] = p["baseUrl"] or base
            host = urllib.parse.urlparse(base).hostname
            if host:
                p["hosts"][host] = p["hosts"].get(host, 0) + 1
        p["conns"].append({
            "id": cid,
            "key": endpoint_key(str(psd.get("connectionProxyUrl") or "")),
            "proxyUrl": str(psd.get("connectionProxyUrl") or ""),
            "poolId": psd.get("proxyPoolId"),
            "enabled": bool(psd.get("connectionProxyEnabled")),
            "lastError": str(d.get("lastError") or ""),
        })
    for prov, p in provs.items():
        host = ""
        if p["hosts"]:
            host = max(p["hosts"].items(), key=lambda kv: kv[1])[0]
        elif prov in PROVIDER_HOST_OVERRIDES:
            host = urllib.parse.urlparse(PROVIDER_HOST_OVERRIDES[prov]).hostname or ""
        p["probeHost"] = host
        p["probeUrl"] = (PROVIDER_HOST_OVERRIDES.get(prov)
                         or (p["baseUrl"] or f"https://{host}/"))
        if not p["probeUrl"].startswith("http"):
            p["probeUrl"] = f"https://{p['probeUrl']}/"
        p["weight"] = len(p["conns"])
    return provs


# --------------------------------------------------------------------- probing
def _curl(proxy: str, url: str, timeout: float = PROBE_TIMEOUT_S) -> tuple[int, float]:
    cmd = [
        "curl", "-sS", "-o", "/dev/null", "-x", proxy, "--max-time", str(int(timeout)),
        "-w", "%{http_code} %{time_total}", url,
    ]
    t0 = time.time()
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout + 3)
        out = (r.stdout or "").strip().split()
        code = int(out[0]) if out and out[0].isdigit() else 0
        lat = float(out[1]) * 1000 if len(out) > 1 else (time.time() - t0) * 1000
        if r.returncode != 0 and code == 0:
            return 0, (time.time() - t0) * 1000
        return code, lat
    except Exception:
        return 0, (time.time() - t0) * 1000


def egress_probe(proxy: str) -> tuple[str | None, float | None, bool]:
    ips, lat = [], []
    for _ in range(2):
        cmd = ["curl", "-sS", "-x", proxy, "--max-time", str(int(PROBE_TIMEOUT_S)),
               "https://api.ipify.org?format=text"]
        t0 = time.time()
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=PROBE_TIMEOUT_S + 3)
            ip = (r.stdout or "").strip()
            if re.match(r"^\d{1,3}(\.\d{1,3}){3}$", ip):
                ips.append(ip)
                lat.append((time.time() - t0) * 1000)
        except Exception:
            pass
    if not ips:
        return None, None, False
    sticky = len(set(ips)) == 1 and len(ips) == 2
    return ips[-1], statistics.median(lat), sticky


def probe_matrix(pool: list[dict], hosts: set[str], workers: int = 16) -> dict:
    """Validate proxies: transport + per-provider TLS reachability + stickiness."""
    results = {
        "egress": {},           # key -> (ip, lat, sticky)
        "host": {},             # (key, host) -> (code, lat)
        "invalidFor": {},       # key -> {host: reason}
        "valid": set(),
    }
    tasks = []
    for rec in pool:
        tasks.append(("egress", rec["key"], None))
        for h in hosts:
            tasks.append(("host", rec["key"], h))
    bykey = {r["key"]: r for r in pool}

    def run(task):
        kind, key, host = task
        url = bykey[key]["url"]
        if kind == "egress":
            return task, egress_probe(url)
        return task, _curl(url, f"https://{host}/")

    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
        for task, res in ex.map(run, tasks):
            kind, key, host = task
            if kind == "egress":
                ip, lat, sticky = res
                results["egress"][key] = (ip, lat, sticky)
            else:
                code, lat = res
                results["host"][(key, host)] = (code, lat)
                if code in BLOCK_CODES:
                    results["invalidFor"].setdefault(key, {})[host] = f"http {code}"
                elif code == 0:
                    results["invalidFor"].setdefault(key, {})[host] = "tls/connect fail"
                elif code >= 500:
                    results["invalidFor"].setdefault(key, {})[host] = f"http {code}"

    for rec in pool:
        ip, lat, sticky = results["egress"].get(rec["key"], (None, None, False))
        rec["egressIp"] = ip
        rec["probeLatencyMs"] = lat
        rec["sticky"] = bool(sticky)
        if ip:
            results["valid"].add(rec["key"])
    return results


def usable_for(rec: dict, host: str, results: dict) -> bool:
    if not rec.get("egressIp"):
        return False
    if not host:
        return True
    return host not in (results["invalidFor"].get(rec["key"]) or {})


# ------------------------------------------------------------------ allocation
def allocate(provs: dict[str, dict], pool: list[dict], results: dict,
             max_per_exit: int, max_exits_per_provider: int | None) -> dict:
    """Weighted buckets with isolation, capacity caps and stable per-conn bindings."""
    alive = sorted([r for r in pool if r.get("egressIp")],
                   key=lambda r: (0 if r.get("sticky") else 1, r.get("probeLatencyMs") or 9e9))
    total = sum(p["weight"] for p in provs.values())
    if not alive or not total:
        return {"providers": {}, "endpoints": {}, "total": total, "aliveEndpoints": 0, "deficit": 0}

    cap = max(1, max_per_exit)
    order = sorted(provs.items(), key=lambda kv: (-kv[1]["weight"], kv[0]))
    buckets: dict[str, list[dict]] = {prov: [] for prov in provs}
    owner: dict[str, set[str]] = {}
    free = list(alive)
    mxe = max_exits_per_provider or 10 ** 6
    demand = {prov: min(mxe, max(1, math.ceil(p["weight"] / cap))) for prov, p in order}

    def take(prov: str, n: int) -> int:
        host = provs[prov]["probeHost"]
        got = 0
        for rec in list(free):
            if got >= n:
                break
            if usable_for(rec, host, results):
                buckets[prov].append(rec)
                free.remove(rec)
                owner.setdefault(rec["key"], set()).add(prov)
                got += 1
        return got

    # phase 1 - one exclusive exit per provider while the pool allows
    for prov, _ in order:
        if not free:
            break
        take(prov, 1)

    # phase 2 - weighted extras, least-covered provider first
    remaining = {prov: demand[prov] - len(buckets[prov]) for prov, _ in order}
    while free:
        cand = [prov for prov, _ in order if remaining.get(prov, 0) > 0]
        if not cand:
            break
        cand.sort(key=lambda p: -provs[p]["weight"] / max(1, len(buckets[p])))
        if take(cand[0], 1):
            remaining[cand[0]] -= 1
        else:
            remaining[cand[0]] = 0

    # phase 3 - capacity overflow shares exits, at most 2 providers per exit
    for prov, p in order:
        if not alive:
            break
        while p["weight"] / max(1, len(buckets[prov])) > cap:
            host = p["probeHost"]
            mine = {r["key"] for r in buckets[prov]}
            shared = [r for r in alive
                      if r["key"] not in mine
                      and len(owner.get(r["key"], ())) < 2
                      and usable_for(r, host, results)]
            if not shared:
                break
            shared.sort(key=lambda r: (len(owner.get(r["key"], ())), r.get("probeLatencyMs") or 9e9))
            rec = shared[0]
            buckets[prov].append(rec)
            owner.setdefault(rec["key"], set()).add(prov)

    # bindings: keep validated existing bindings (session stability), else least-loaded
    plan: dict[str, dict] = {}
    for prov, p in order:
        host = p["probeHost"]
        _seen: set[str] = set()
        valid = []
        for r in buckets[prov]:
            if r["key"] in _seen or not usable_for(r, host, results):
                continue
            _seen.add(r["key"])
            valid.append(r)
        if not valid:
            plan[prov] = {"endpoints": [], "assign": {}, "status": "no-valid-exit"}
            continue
        vkeys = {r["key"]: r["url"] for r in valid}
        load: dict[str, int] = {k: 0 for k in vkeys}
        assign: dict[str, str] = {}
        pending = []
        for c in p["conns"]:
            k = endpoint_key(c["proxyUrl"])
            if k in vkeys and load[k] < math.ceil(p["weight"] / len(vkeys)) + 1:
                assign[c["id"]] = vkeys[k]
                load[k] += 1
            else:
                pending.append(c["id"])
        for cid in pending:
            k = min(load, key=lambda x: load[x])
            assign[cid] = vkeys[k]
            load[k] += 1
        plan[prov] = {"endpoints": [r["url"] for r in valid], "assign": assign, "status": "ok"}

    endpoints: dict[str, dict] = {}
    for prov, p in plan.items():
        for url in p["assign"].values():
            key = endpoint_key(url)
            rec = endpoints.setdefault(key, {"url": url, "providers": [], "conns": 0,
                                             "latencyMs": pool_lat(pool, url)})
            rec["conns"] += 1
            if prov not in rec["providers"]:
                rec["providers"].append(prov)

    ideal_exits = math.ceil(total / cap)
    return {"providers": plan, "endpoints": endpoints, "total": total,
            "aliveEndpoints": len(alive), "cap": cap,
            "deficit": max(0, ideal_exits - len(alive)),
            "idealExits": ideal_exits}


# --------------------------------------------------------------------- applying
def apply_plan(plan: dict, provs: dict[str, dict], pool: list[dict], restart: bool) -> dict:
    ts = int(time.time())
    shutil.copy2(DB_PATH, f"{DB_PATH}.bak-alloc-{ts}")
    by_key = {r["key"]: r for r in pool}
    pool_id_by_key = {r["key"]: r.get("poolId") for r in pool}

    con = sqlite3.connect(DB_PATH, timeout=60)
    con.execute("PRAGMA journal_mode=WAL")
    cur = con.cursor()
    t = now_iso()
    changed = kept = 0
    counts: dict[str, int] = {}

    for prov, p in plan["providers"].items():
        conns = {c["id"]: c for c in provs[prov]["conns"]}
        for cid, url in p["assign"].items():
            cur_url = conns[cid]["proxyUrl"]
            ok_current = (cur_url == url and conns[cid]["poolId"] in (None, "")
                          and conns[cid]["enabled"]
                          and not re.search(r"proxy|tunnel|ssl|timeout|ECONN|ETIMEDOUT", conns[cid]["lastError"], re.I))
            if ok_current:
                kept += 1
                counts[endpoint_key(url)] = counts.get(endpoint_key(url), 0) + 1
                continue
            row = cur.execute("SELECT data FROM providerConnections WHERE id=?", (cid,)).fetchone()
            if not row:
                continue
            try:
                d = json.loads(row[0]) if row[0] else {}
            except Exception:
                d = {}
            psd = d.setdefault("providerSpecificData", {})
            psd["connectionProxyEnabled"] = True
            psd["connectionProxyUrl"] = url
            psd["proxyPoolId"] = None
            psd["connectionProxyPoolId"] = None
            psd["connectionNoProxy"] = psd.get("connectionNoProxy") or "127.0.0.1,localhost,"
            d["connectionProxyEnabled"] = True
            d["connectionProxyUrl"] = url
            d["proxyPoolId"] = None
            cur.execute("UPDATE providerConnections SET data=?, updatedAt=? WHERE id=?",
                        (json.dumps(d, ensure_ascii=False), t, cid))
            changed += 1
            counts[endpoint_key(url)] = counts.get(endpoint_key(url), 0) + 1

    # audit counter on proxyPools rows we actually used
    for key, n in counts.items():
        pid = pool_id_by_key.get(key)
        if not pid:
            continue
        row = cur.execute("SELECT data FROM proxyPools WHERE id=?", (pid,)).fetchone()
        if not row:
            continue
        try:
            d = json.loads(row[0]) if row[0] else {}
        except Exception:
            d = {}
        d["boundConnectionCount"] = n
        cur.execute("UPDATE proxyPools SET data=?, updatedAt=? WHERE id=?",
                    (json.dumps(d, ensure_ascii=False), t, pid))

    con.commit()
    con.close()

    state = {
        "updatedAt": now_iso(),
        "allocator": "provider_proxy_allocator.py",
        "providers": {p: {"endpoints": v["endpoints"],
                          "conns": len(v["assign"])} for p, v in plan["providers"].items()},
        "endpoints": {k: {"url": v["url"], "providers": sorted(set(v["providers"])),
                          "conns": v["conns"]} for k, v in plan["endpoints"].items()},
        "changed": changed,
        "kept": kept,
    }
    tmp = STATE_PATH + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(state, fh, indent=1)
    os.replace(tmp, STATE_PATH)

    if restart:
        subprocess.run(["sudo", "systemctl", "restart", "aries-router"], check=False)
        log("aries-router restarted")
    return {"changed": changed, "kept": kept, "backup": f"{DB_PATH}.bak-alloc-{ts}"}


# ------------------------------------------------------------------------ main
def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--report", action="store_true")
    ap.add_argument("--restart", action="store_true")
    ap.add_argument("--max-per-exit", type=int, default=0)
    ap.add_argument("--max-exits-per-provider", type=int, default=0)
    ap.add_argument("--workers", type=int, default=16)
    ap.add_argument("--include-gateway", action="store_true")
    args = ap.parse_args()
    if not (args.apply or args.report):
        ap.print_help()
        return 2

    pool = load_pool()
    provs = load_providers(args.include_gateway)
    if not pool or not provs:
        log(f"pool={len(pool)} providers={len(provs)} -> nothing to do")
        return 0
    hosts = {p["probeHost"] for p in provs.values() if p["probeHost"]}
    log(f"pool={len(pool)} providers={len(provs)} conns={sum(p['weight'] for p in provs.values())} hosts={len(hosts)}")

    results = probe_matrix(pool, hosts, workers=args.workers)
    alive = [r for r in pool if r.get("egressIp")]
    log(f"alive={len(alive)}/{len(pool)} sticky={sum(1 for r in alive if r['sticky'])}")

    total = sum(p["weight"] for p in provs.values())
    max_per_exit = args.max_per_exit or max(8, math.ceil(total / max(1, len(alive))))
    mxe = args.max_exits_per_provider or None
    plan = allocate(provs, pool, results, max_per_exit, mxe)

    print("\n=== PROVIDER -> ENDPOINT BUCKETS ===")
    for prov, p in sorted(plan["providers"].items(), key=lambda kv: -len(kv[1]["assign"])):
        eps = p["endpoints"]
        lat = [x for x in (pool_lat(pool, u) for u in eps) if x]
        med = f" probeLat~{statistics.median(lat):.0f}ms" if lat else ""
        print(f"{prov:58} conns={len(p['assign']):4d} exits={len(eps):2d} "
              f"per-exit={len(p['assign'])/max(1,len(eps)):5.1f}{med}")
        if p.get("status") != "ok":
            print(f"    !! no exit passes {provs[prov]['probeHost']} validation - existing bindings left untouched")
        for u in eps:
            print(f"    {u}")

    print(f"\n[capacity] alive_exits={plan.get('aliveEndpoints')} cap={plan.get('cap')}/exit "
          f"ideal_exits={plan.get('idealExits')} deficit={plan.get('deficit')} "
          f"(pool-bound: -–max-per-exit {plan.get('cap')} forces sharing; lower it and harvest more exits)")

    print("\n=== ENDPOINT LOAD ===")
    for key, rec in sorted(plan["endpoints"].items(), key=lambda kv: -kv[1]["conns"]):
        print(f"{rec['url']:58} conns={rec['conns']:4d} providers={len(set(rec['providers']))}")
    blocked = {k: v for k, v in results["invalidFor"].items()}
    if blocked:
        print(f"\n=== PROVIDER-LEVEL REJECTIONS ({len(blocked)} endpoints) ===")
        for key, m in list(blocked.items())[:12]:
            print(f"{key:30} {m}")

    if args.apply:
        out = apply_plan(plan, provs, pool, args.restart)
        print(f"\n[apply] changed={out['changed']} kept={out['kept']} backup={out['backup']}")
        print(f"[apply] state -> {STATE_PATH}")
    return 0


def pool_lat(pool: list[dict], url: str):
    key = endpoint_key(url)
    for r in pool:
        if r["key"] == key:
            return r.get("probeLatencyMs") or r.get("latencyMs")
    return None


if __name__ == "__main__":
    sys.exit(main())
