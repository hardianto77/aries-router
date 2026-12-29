#!/usr/bin/env python3
"""Sync a legitimate FreePI CLI login (~/.free-pi/agent/credentials.json) into Aries Router DB."""
import json
import os
import sqlite3
import subprocess
import sys
import uuid
from datetime import datetime, timezone

CRED_PATH = "/home/ubuntu/.free-pi/agent/credentials.json"
DB_PATH = "/home/ubuntu/.aries-router/db/data.sqlite"
CLI_VERSION = os.environ.get("FREEPI_CLI_VERSION", "0.6.45")


def probe_token(tok: str) -> tuple[str, str]:
    r = subprocess.run(
        [
            "curl", "-sS", "-w", "\n%{http_code}", "--max-time", "12",
            "-x", "socks5://127.0.0.1:40000",
            "-H", "Authorization: Bearer " + tok,
            "-H", "Content-Type: application/json",
            "-H", f"x-client-version: {CLI_VERSION}",
            "-H", "x-session-id: " + str(uuid.uuid4()),
            "-d", "{\"model\":\"particle\",\"messages\":[{\"role\":\"user\",\"content\":\"Reply OK\"}],\"max_tokens\":32,\"stream\":false}",
            "https://api.freepi.ai/v1/chat/completions",
        ],
        capture_output=True,
        text=True,
    )
    parts = r.stdout.rsplit("\n", 1)
    code = parts[-1].strip() if len(parts) == 2 else "?"
    txt = ""
    try:
        j = json.loads(parts[0])
        txt = ((j.get("choices", [{}])[0].get("message") or {}).get("content") or "").replace("\n", " ")[:120]
    except Exception:
        txt = parts[0].replace("\n", " ")[:120]
    return code, txt


def main() -> int:
    if not os.path.exists(CRED_PATH):
        print(f"Missing {CRED_PATH} — run `free-pi-cli --new` and sign in first.")
        return 1

    cred = json.load(open(CRED_PATH))
    tok = (cred.get("token") or cred.get("accessToken") or cred.get("access_token") or "").strip()
    if not tok:
        print(f"No token found in {CRED_PATH}")
        return 1

    code, txt = probe_token(tok)
    paused = ("not viewing ads" in txt.lower()) or ("ad and training supported" in txt.lower())
    print(f"CLI token probe: HTTP={code} paused={paused} preview={txt[:70]!r}")
    if code not in ("200", "409"):
        print("Token is not active/valid; aborting DB sync.")
        return 1
    if paused:
        print("Account is currently AD_PAUSED on FreePI upstream; run `free-pi-cli` / `/feedback` before syncing.")
        return 2

    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    con = sqlite3.connect(DB_PATH, timeout=30)
    con.execute("PRAGMA busy_timeout=30000")

    # Reuse existing CLI-synced connection or revoked wonderland255 slot if present, else insert new
    target_id = None
    for rid, ds in con.execute("SELECT id, data FROM providerConnections WHERE provider=\"freepi\"").fetchall():
        d = json.loads(ds)
        if d.get("accessToken") == tok:
            target_id = rid
            break
        if (d.get("providerSpecificData") or {}).get("syncedFromCli"):
            target_id = rid
    if not target_id:
        for rid, is_act, ds in con.execute("SELECT id, isActive, data FROM providerConnections WHERE provider=\"freepi\" AND isActive=0").fetchall():
            target_id = rid
            break

    if target_id:
        ds = con.execute("SELECT data FROM providerConnections WHERE id=?", (target_id,)).fetchone()[0]
        d = json.loads(ds)
    else:
        target_id = f"freepi-cli-{uuid.uuid4().hex[:8]}"
        d = {"id": target_id, "provider": "freepi", "name": "FreePI (CLI Sync)", "createdAt": now_iso}

    psd = dict(d.get("providerSpecificData") or {})
    psd.update({
        "syncedFromCli": True,
        "proxyPoolId": "warp-local-40000",
        "connectionProxyPoolId": "warp-local-40000",
        "connectionProxyEnabled": True,
        "connectionProxyUrl": "socks5://127.0.0.1:40000",
        "strictProxy": False,
    })
    d.update({
        "authType": "oauth",
        "accessToken": tok,
        "apiKey": None,
        "isActive": True,
        "testStatus": "active",
        "errorCode": None,
        "lastError": None,
        "rateLimitedUntil": None,
        "backoffLevel": 0,
        "updatedAt": now_iso,
        "providerSpecificData": psd,
    })
    for mk in [mk for mk in list(d.keys()) if mk.startswith("modelLock_")]:
        del d[mk]

    exists = con.execute("SELECT 1 FROM providerConnections WHERE id=?", (target_id,)).fetchone()
    if exists:
        con.execute("UPDATE providerConnections SET isActive=1, data=?, updatedAt=? WHERE id=?", (json.dumps(d), now_iso, target_id))
    else:
        con.execute(
            "INSERT INTO providerConnections (id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (target_id, "freepi", "oauth", d.get("name"), d.get("email"), 1, 1, json.dumps(d), now_iso, now_iso),
        )
    con.commit()
    con.close()
    print(f"Synced FreePI CLI token into Aries Router connection {target_id}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
