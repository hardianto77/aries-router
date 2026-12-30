"use client";

import { useState } from "react";
import PropTypes from "prop-types";
import { Modal, Button, Input, Badge, Select } from "@/shared/components";

const DEFAULT_BRIDGE_BASE = "http://127.0.0.1:18611/v1";

/**
 * FreeMilk (Milq) authentication modal.
 * Ports PXIAOHE/opencode-freemilk-auth (bridge base URL + key + /health + /models)
 * AND keicodex/freemilk-bridge direct profile / credentials.json import.
 */
export default function FreeMilkAuthModal({ isOpen, providerInfo, proxyPools, onSuccess, onClose }) {
  const [tab, setTab] = useState("bridge"); // "bridge" | "profile"
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BRIDGE_BASE);
  const [apiKey, setApiKey] = useState("");
  const [name, setName] = useState("");
  const [profileJson, setProfileJson] = useState("");
  const [proxyPoolId, setProxyPoolId] = useState("__none__");
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [probeInfo, setProbeInfo] = useState(null);
  const [error, setError] = useState(null);

  const resetMessages = () => {
    setError(null);
    setProbeInfo(null);
  };

  const handleProbe = async () => {
    setProbing(true);
    resetMessages();
    try {
      const res = await fetch("/api/oauth/freemilk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "probe",
          baseUrl: baseUrl.trim() || DEFAULT_BRIDGE_BASE,
          apiKey: apiKey.trim(),
          proxyPoolId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!data.valid && data.error) {
        setError(data.error);
        if (data.health) setProbeInfo(data);
        return;
      }
      setProbeInfo(data);
    } catch (err) {
      setError(err?.message || "Probe failed");
    } finally {
      setProbing(false);
    }
  };

  const handleSaveBridge = async () => {
    if (!apiKey.trim()) {
      setError("Bridge key (fmb_... or BRIDGE_API_KEY) is required.");
      return;
    }
    setSaving(true);
    resetMessages();
    try {
      const res = await fetch("/api/oauth/freemilk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "bridge",
          baseUrl: baseUrl.trim() || DEFAULT_BRIDGE_BASE,
          apiKey: apiKey.trim(),
          name: name.trim(),
          proxyPoolId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error || "Failed to connect freemilk-bridge");
        return;
      }
      onSuccess?.(data);
      onClose?.();
    } catch (err) {
      setError(err?.message || "Failed to connect freemilk-bridge");
    } finally {
      setSaving(false);
    }
  };

  const handleSaveProfile = async () => {
    if (!profileJson.trim()) {
      setError("Paste a captured FreeMilk profile JSON or credentials.json.");
      return;
    }
    setSaving(true);
    resetMessages();
    try {
      const res = await fetch("/api/oauth/freemilk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "profile",
          profileJson: profileJson.trim(),
          namePrefix: name.trim() || "FreeMilk",
          baseUrl: baseUrl.trim() || DEFAULT_BRIDGE_BASE,
          proxyPoolId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error || "Failed to import FreeMilk profile(s)");
        return;
      }
      onSuccess?.(data);
      onClose?.();
    } catch (err) {
      setError(err?.message || "Failed to import FreeMilk profile(s)");
    } finally {
      setSaving(false);
    }
  };

  const proxyOptions = [
    { value: "__none__", label: "Direct (no proxy pool)" },
    ...(Array.isArray(proxyPools) ? proxyPools : []).map((p) => ({
      value: p.id,
      label: p.name || p.id,
    })),
  ];

  return (
    <Modal
      isOpen={isOpen}
      title={`Connect ${providerInfo?.name || "FreeMilk (Milq)"}`}
      onClose={onClose}
    >
      <div className="flex flex-col gap-4">
        <div className="flex gap-2">
          <Button
            size="sm"
            variant={tab === "bridge" ? "primary" : "ghost"}
            onClick={() => { setTab("bridge"); resetMessages(); }}
          >
            freemilk-bridge (opencode)
          </Button>
          <Button
            size="sm"
            variant={tab === "profile" ? "primary" : "ghost"}
            onClick={() => { setTab("profile"); resetMessages(); }}
          >
            Direct Profile / credentials.json
          </Button>
        </div>

        {tab === "bridge" ? (
          <>
            <p className="text-xs text-text-muted">
              Connect via a running <code>freemilk-bridge</code> endpoint using either a per-account{" "}
              <code>fmb_...</code> key or master <code>BRIDGE_API_KEY</code>. Verified against{" "}
              <code>GET /v1/models</code> and <code>/health</code>.
            </p>
            <Input
              label="freemilk-bridge Base URL"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={DEFAULT_BRIDGE_BASE}
              hint="Defaults to http://127.0.0.1:18611/v1 (or any remote/Tailscale bridge /v1 URL)."
            />
            <div className="flex gap-2 items-end">
              <Input
                label="Bridge Key"
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="fmb_acct-... or BRIDGE_API_KEY"
                className="flex-1"
              />
              <Button
                variant="secondary"
                onClick={handleProbe}
                disabled={probing || saving}
              >
                {probing ? "Probing..." : "Test Bridge"}
              </Button>
            </div>
            <Input
              label="Connection Name (optional)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="FreeMilk Pool 1"
            />
          </>
        ) : (
          <>
            <p className="text-xs text-text-muted">
              Import captured FreeMilk upstream profiles directly without running Python{" "}
              <code>freemilk-bridge</code>. Accepts a single profile{" "}
              <code>{"{ baseURL, apiKey, protocol, models, refreshCredentials }"}</code> or a full{" "}
              <code>credentials.json</code> (with <code>accounts[]</code>).
            </p>
            <Input
              label="Name Prefix (optional)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="FreeMilk"
            />
            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-medium text-text-main">Profile / credentials.json</label>
              <textarea
                className="w-full rounded border border-border bg-sidebar p-2.5 text-xs font-mono min-h-[150px] resize-y focus:outline-none focus:border-primary"
                value={profileJson}
                onChange={(e) => setProfileJson(e.target.value)}
                placeholder={'{\n  "baseURL": "https://provider.example/v1",\n  "apiKey": "sk-...",\n  "protocol": "openai",\n  "models": { "opus-5.5": "upstream-model-id" }\n}'}
              />
            </div>
          </>
        )}

        {proxyOptions.length > 1 && (
          <Select
            label="Proxy Pool"
            value={proxyPoolId}
            onChange={(e) => setProxyPoolId(e.target.value)}
            options={proxyOptions}
          />
        )}

        {probeInfo && (
          <div className="p-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-xs flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <Badge variant="success">Verified</Badge>
              <span className="font-mono">{probeInfo.baseUrl}</span>
            </div>
            {probeInfo.health?.summary && (
              <span className="text-text-muted">Health: {probeInfo.health.summary}</span>
            )}
            {Array.isArray(probeInfo.models) && probeInfo.models.length > 0 && (
              <span className="text-text-muted">Models: {probeInfo.models.join(", ")}</span>
            )}
          </div>
        )}

        {error && (
          <div className="p-2.5 rounded-lg border border-red-500/30 bg-red-500/10 text-xs text-red-400 break-words">
            {error}
          </div>
        )}

        <div className="flex gap-2 pt-1">
          <Button
            onClick={tab === "bridge" ? handleSaveBridge : handleSaveProfile}
            disabled={saving || probing || (tab === "bridge" ? !apiKey.trim() : !profileJson.trim())}
            fullWidth
          >
            {saving ? "Saving..." : tab === "bridge" ? "Verify & Connect" : "Import FreeMilk Profile(s)"}
          </Button>
          <Button variant="ghost" onClick={onClose} fullWidth>
            Cancel
          </Button>
        </div>
      </div>
    </Modal>
  );
}

FreeMilkAuthModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  providerInfo: PropTypes.object,
  proxyPools: PropTypes.array,
  onSuccess: PropTypes.func,
  onClose: PropTypes.func,
};
