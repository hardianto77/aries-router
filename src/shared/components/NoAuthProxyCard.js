"use client";

import { useCallback, useEffect, useState } from "react";
import PropTypes from "prop-types";
import Card from "./Card";
import Button from "./Button";
import Select from "./Select";
import Badge from "./Badge";

const NONE_PROXY_POOL_VALUE = "__none__";
const ALL_POOLS_VALUE = "__all__";
const STRATEGIES = [
  { value: "none", label: "None (single pool)" },
  { value: "round-robin", label: "Round-robin" },
  { value: "random", label: "Random" },
];

export default function NoAuthProxyCard({ providerId, onSyncProxy, onSyncWarp, syncing = null }) {
  const [proxyPools, setProxyPools] = useState([]);
  const [proxyPoolId, setProxyPoolId] = useState(NONE_PROXY_POOL_VALUE);
  const [rotateStrategy, setRotateStrategy] = useState("none");
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [opencodeInstalled, setOpencodeInstalled] = useState(true);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const loadNoAuthProxyState = useCallback(() => {
    let cancelled = false;
    Promise.all([
      fetch("/api/proxy-pools?isActive=true", { cache: "no-store" }).then((r) => r.ok ? r.json() : { proxyPools: [] }),
      fetch("/api/settings", { cache: "no-store" }).then((r) => r.ok ? r.json() : {}),
      fetch("/api/providers", { cache: "no-store" }).then((r) => r.ok ? r.json() : {}),
    ]).then(([poolData, settingsData, providersData]) => {
      if (cancelled) return;
      const livePools = (poolData.proxyPools || []).filter(
        (p) => p?.isActive === true && (!p.testStatus || p.testStatus === "active" || p.testStatus === "working")
      );
      setProxyPools(livePools);
      const override = (settingsData.providerStrategies || {})[providerId] || {};
      const savedPoolId = override.proxyPoolId;
      const poolStillExists =
        savedPoolId === NONE_PROXY_POOL_VALUE ||
        savedPoolId === ALL_POOLS_VALUE ||
        savedPoolId === "resi-gw-20188" ||
        livePools.some((p) => p.id === savedPoolId);
      setProxyPoolId(poolStillExists ? savedPoolId : NONE_PROXY_POOL_VALUE);
      setRotateStrategy(override.rotateStrategy || "none");
      if (providersData?.opencodeInstalled !== undefined) {
        setOpencodeInstalled(Boolean(providersData.opencodeInstalled));
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [providerId]);

  useEffect(() => {
    const cancel = loadNoAuthProxyState();
    const onSynced = () => loadNoAuthProxyState();
    window.addEventListener("aries:proxy-synced", onSynced);
    return () => {
      cancel();
      window.removeEventListener("aries:proxy-synced", onSynced);
    };
  }, [loadNoAuthProxyState]);

  const save = useCallback(async (poolId, strategy) => {
    setSaving(true);
    try {
      const res = await fetch("/api/settings", { cache: "no-store" });
      const data = res.ok ? await res.json() : {};
      const current = data.providerStrategies || {};
      const override = { ...(current[providerId] || {}) };
      if (poolId === NONE_PROXY_POOL_VALUE) {
        delete override.proxyPoolId;
      } else {
        override.proxyPoolId = poolId;
      }
      if (strategy === "none") delete override.rotateStrategy;
      else override.rotateStrategy = strategy;
      const updated = { ...current };
      if (Object.keys(override).length === 0) delete updated[providerId];
      else updated[providerId] = override;
      await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerStrategies: updated }),
      });
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), 1500);
    } catch (e) {
      console.log("Save proxy config error:", e);
    } finally {
      setSaving(false);
    }
  }, [providerId]);

  const handlePoolChange = (newPoolId) => {
    setProxyPoolId(newPoolId);
    save(newPoolId, rotateStrategy);
  };

  const handleStrategyChange = (newStrategy) => {
    setRotateStrategy(newStrategy);
    save(proxyPoolId, newStrategy);
  };

  const canRotate = proxyPools.length >= 2;
  const isRotation = rotateStrategy !== "none";

  const proxyPoolOptions = [
    { value: ALL_POOLS_VALUE, label: `All Active Pools (Unlimited · ${proxyPools.length} active)` },
    { value: NONE_PROXY_POOL_VALUE, label: "None (direct / unproxied)" },
    ...(proxyPoolId === "resi-gw-20188" ? [{ value: "resi-gw-20188", label: "Residential Gateway (127.0.0.1:20188)" }] : []),
    ...proxyPools.map((pool) => ({ value: pool.id, label: pool.name })),
  ];

  return (
    <Card>
      <div className="flex items-center gap-3 mb-4">
        <div className="inline-flex items-center justify-center w-10 h-10 rounded-full bg-green-500/10 text-green-500">
          <span className="material-symbols-outlined text-[20px]">lock_open</span>
        </div>
        <div className="flex-1">
          <p className="text-sm font-medium">No authentication required</p>
          <p className="text-xs text-text-muted">
            Ready to use as-is, or route it through a proxy pool to bypass IP-based limits.
          </p>
        </div>
        {savedFlash && <Badge variant="success" size="sm">Saved</Badge>}
      </div>

      {onSyncProxy && onSyncWarp && (
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 mb-4">
          <Button
            size="sm"
            variant="outline"
            icon="lan"
            onClick={onSyncProxy}
            disabled={!!syncing}
            className="w-full sm:w-auto bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/30 hover:bg-blue-500/20"
            title="Verify live residential proxies (harvest more if low) and bind to this provider"
          >
            {syncing === "proxy" ? "Importing Proxy..." : "Import Proxy"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            icon="cloud_sync"
            onClick={onSyncWarp}
            disabled={!!syncing}
            className="w-full sm:w-auto bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/30 hover:bg-purple-500/20"
            title="Verify fresh live Cloudflare WARP identity and bind it to this provider"
          >
            {syncing === "warp" ? "Refreshing WARP..." : "Refresh WARP IP"}
          </Button>
        </div>
      )}

      <div className="space-y-4">
        <Select
          label="Proxy Source"
          value={proxyPoolId}
          onChange={(e) => handlePoolChange(e.target.value)}
          disabled={saving || isRotation}
          options={proxyPoolOptions}
          hint={
            isRotation
              ? "Rotation is on, so it uses every active proxy pool. The pool selector is ignored."
              : undefined
          }
        />

        {proxyPools.length > 0 && (
          <Select
            label="Rotation Strategy"
            value={rotateStrategy}
            onChange={(e) => handleStrategyChange(e.target.value)}
            disabled={saving || !canRotate}
            options={STRATEGIES}
            hint={
              canRotate
                ? "Rotate across all active proxy pools on every request"
                : "Add at least 2 active proxy pools to enable rotation"
            }
          />
        )}
      </div>
    </Card>
  );
}

NoAuthProxyCard.propTypes = {
  providerId: PropTypes.string.isRequired,
  onSyncProxy: PropTypes.func,
  onSyncWarp: PropTypes.func,
  syncing: PropTypes.string,
};