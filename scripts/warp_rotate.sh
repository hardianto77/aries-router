#!/bin/bash
exec 9>/home/ubuntu/.warp_rotate.lock
flock -w 15 9 || exit 1

LOG_FILE="/home/ubuntu/warp_rotate.log"
PROXY_URL="socks5://127.0.0.1:40000"
TRACE_URL="https://1.1.1.1/cdn-cgi/trace"
FLAG_PROBE_URL="https://opencode.ai/zen/v1/models"
DB_PATH="/home/ubuntu/.aries-router/db/data.sqlite"

log() {
  echo "[$(date "+%Y-%m-%d %H:%M:%S")] $1" >> "$LOG_FILE"
}

probe_warp() {
  curl -sS -m 5 -x "$PROXY_URL" "$TRACE_URL" 2>/dev/null || true
}

probe_flag_code() {
  curl -sS -m 7 -x "$PROXY_URL" -o /dev/null -w "%{http_code}" "$FLAG_PROBE_URL" 2>/dev/null || echo "000"
}

sync_warp_db() {
  local ip="$1" loc="$2"
  python3 - "$DB_PATH" "$ip" "$loc" << "PY" 2>/dev/null || true
import json, sqlite3, sys
from datetime import datetime, timezone
db_path, ip, loc = sys.argv[1], sys.argv[2], sys.argv[3]
now = datetime.now(timezone.utc).isoformat()
con = sqlite3.connect(db_path, timeout=10)
row = con.execute("SELECT data FROM proxyPools WHERE id=?", ("warp-local-40000",)).fetchone()
d = json.loads(row[0] or "{}") if row else {"id": "warp-local-40000", "name": "WARP Local (pinned)", "proxyUrl": "socks5://127.0.0.1:40000", "type": "socks5"}
d.update({"isActive": True, "testStatus": "active", "egressIp": ip, "ingressIp": ip, "loc": loc, "countryCode": loc, "proxyFlagged": False, "lastError": None, "lastTestedAt": now})
if row:
    con.execute("UPDATE proxyPools SET isActive=1, testStatus=\"active\", data=?, updatedAt=? WHERE id=?", (json.dumps(d), now, "warp-local-40000"))
else:
    con.execute("INSERT INTO proxyPools (id, isActive, testStatus, data, createdAt, updatedAt) VALUES (\"warp-local-40000\", 1, \"active\", ?, ?, ?)", (json.dumps(d), now, now))
con.commit()
con.close()
PY
}

STATUS_OUT="$(warp-cli status 2>&1 || true)"
if echo "$STATUS_OUT" | grep -qiE "Missing registration|Registration missing"; then
  warp-cli --accept-tos registration new >>"$LOG_FILE" 2>&1 || true
fi

warp-cli mode proxy >>"$LOG_FILE" 2>&1 || true
warp-cli proxy port 40000 >>"$LOG_FILE" 2>&1 || true

# Only disconnect/reconnect when --force is passed, WARP is dead, or IP is flagged (403/429)
if [ "${1:-}" != "--force" ]; then
  PRE_PROBE="$(probe_warp)"
  if echo "$PRE_PROBE" | grep -qE "warp=(on|plus)"; then
    PRE_IP="$(echo "$PRE_PROBE" | awk -F= "/^ip=/{print \$2}" | tr -d "\r")"
    PRE_LOC="$(echo "$PRE_PROBE" | awk -F= "/^loc=/{print \$2}" | tr -d "\r")"
    PRE_COLO="$(echo "$PRE_PROBE" | awk -F= "/^colo=/{print \$2}" | tr -d "\r")"
    PRE_STATE="$(echo "$PRE_PROBE" | awk -F= "/^warp=/{print \$2}" | tr -d "\r")"
    FLAG_CODE="$(probe_flag_code)"
    if [ "$FLAG_CODE" != "403" ] && [ "$FLAG_CODE" != "429" ] && [ "$FLAG_CODE" != "000" ]; then
      sync_warp_db "$PRE_IP" "$PRE_LOC"
      log "[WARP-KEEP] healthy & unflagged (http=$FLAG_CODE): $PRE_IP loc=$PRE_LOC colo=$PRE_COLO warp=$PRE_STATE"
      echo "egress=$PRE_IP loc=$PRE_LOC colo=$PRE_COLO warp=$PRE_STATE http=$FLAG_CODE"
      exit 0
    fi
    log "[WARP-FLAG] $PRE_IP flagged/unreachable (http=$FLAG_CODE), rotating for fresh clean IP..."
  fi
fi

IP=""
LOC=""
WARP_STATE=""
COLO=""
FLAG_CODE="000"

for attempt in 1 2 3; do
  warp-cli disconnect >>"$LOG_FILE" 2>&1 || true
  sleep 2
  warp-cli connect >>"$LOG_FILE" 2>&1 || true

  IP=""
  LOC=""
  WARP_STATE=""
  COLO=""
  for i in $(seq 1 12); do
    sleep 1
    OUT="$(probe_warp)"
    if echo "$OUT" | grep -qE "warp=(on|plus)"; then
      IP="$(echo "$OUT" | awk -F= "/^ip=/{print \$2}" | tr -d "\r")"
      LOC="$(echo "$OUT" | awk -F= "/^loc=/{print \$2}" | tr -d "\r")"
      WARP_STATE="$(echo "$OUT" | awk -F= "/^warp=/{print \$2}" | tr -d "\r")"
      COLO="$(echo "$OUT" | awk -F= "/^colo=/{print \$2}" | tr -d "\r")"
      break
    fi
  done

  if [ -n "$IP" ] && [ -n "$WARP_STATE" ]; then
    FLAG_CODE="$(probe_flag_code)"
    if [ "$FLAG_CODE" != "403" ] && [ "$FLAG_CODE" != "429" ] && [ "$FLAG_CODE" != "000" ]; then
      sync_warp_db "$IP" "$LOC"
      log "[WARP-OK] attempt=$attempt egress=$IP loc=$LOC colo=$COLO warp=$WARP_STATE http=$FLAG_CODE"
      echo "egress=$IP loc=$LOC colo=$COLO warp=$WARP_STATE http=$FLAG_CODE"
      exit 0
    fi
    log "[WARP-RETRY] attempt=$attempt IP=$IP returned http=$FLAG_CODE, rotating again..."
  fi
done

if [ -n "$IP" ] && [ -n "$WARP_STATE" ]; then
  python3 - "$DB_PATH" "$IP" "$LOC" "$FLAG_CODE" << "PY" 2>/dev/null || true
import json, sqlite3, sys
from datetime import datetime, timezone
db_path, ip, loc, code = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
now = datetime.now(timezone.utc).isoformat()
flagged = code in ("403", "429")
st = "proxy_flagged" if flagged else "error"
con = sqlite3.connect(db_path, timeout=10)
row = con.execute("SELECT data FROM proxyPools WHERE id=?", ("warp-local-40000",)).fetchone()
if row:
    d = json.loads(row[0] or "{}")
    d.update({"isActive": False, "testStatus": st, "egressIp": ip, "ingressIp": ip, "loc": loc, "countryCode": loc, "proxyFlagged": flagged, "lastError": f"WARP flag/health probe returned HTTP {code}", "lastTestedAt": now})
    con.execute("UPDATE proxyPools SET isActive=0, testStatus=?, data=?, updatedAt=? WHERE id=?", (st, json.dumps(d), now, "warp-local-40000"))
    con.commit()
con.close()
PY
  log "[WARP-BLOCKED] refusing flagged/unhealthy WARP after 3 rotations: egress=$IP loc=$LOC colo=$COLO http=$FLAG_CODE"
  echo "egress=$IP loc=$LOC colo=$COLO warp=$WARP_STATE http=$FLAG_CODE flagged=1" >&2
  exit 1
fi

log "[WARP-ERR] Failed to verify live Cloudflare WARP egress via $PROXY_URL"
exit 1
