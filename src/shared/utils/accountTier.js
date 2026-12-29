/**
 * accountTier.js — normalize account plan/tier metadata across providers
 * (e.g. Free, Plus, Pro, Max, Ultra, Standard, Team, Enterprise).
 */

const TIER_KEYS = [
  "accountTier",
  "subscriptionTier",
  "subscriptionType",
  "rateLimitTier",
  "chatgptPlanType",
  "copilotPlan",
  "zedPlan",
  "planType",
  "planName",
  "membershipType",
  "tier",
  "tierId",
  "plan",
  "sku",
  "accessTypeSku",
  "accountType",
  "currentTierId",
  "paidTierId",
];

export function formatTierLabel(raw) {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();

  if (lower === "g1-pro-tier-standard") return "Standard / Pro";
  if (lower === "g1-pro-tier") return "G1 Pro";
  if (lower === "g1-ultra-tier") return "G1 Ultra";
  if (lower === "standard-tier" || lower === "standard") return "Standard";
  if (lower === "ultra-tier" || lower === "ultra") return "Ultra";
  if (lower === "pro-tier" || lower === "pro" || lower === "individual_pro" || lower === "copilot_pro") return "Pro";
  if (lower === "pro_plus" || lower === "pro-plus" || lower === "copilot_pro_plus") return "Pro+";
  if (lower === "plus-tier" || lower === "plus") return "Plus";
  if (lower === "free-tier" || lower === "free" || lower === "copilot_free") return "Free";
  if (lower === "individual") return "Individual";
  if (lower === "team") return "Team";
  if (lower === "enterprise" || lower === "copilot_enterprise") return "Enterprise";
  if (lower === "business" || lower === "copilot_for_business") return "Business";
  if (lower === "edu" || lower === "education") return "Education";

  // Claude Code OAuth rateLimitTier / subscriptionType strings
  if (lower.includes("max_20x") || lower.includes("max-20x")) return "Max 20x";
  if (lower.includes("max_5x") || lower.includes("max-5x")) return "Max 5x";
  if (lower === "default_claude_max" || lower === "claude_max" || lower === "max") return "Max";
  if (lower === "default_claude_pro" || lower === "claude_pro") return "Pro";

  // Zed / Kiro / Cursor style slugs
  if (lower === "zed_free") return "Zed Free";
  if (lower === "zed_pro") return "Zed Pro";
  if (lower === "zed_pro_trial") return "Zed Pro Trial";
  if (lower === "zed_student") return "Zed Student";
  if (lower === "zed_business") return "Zed Business";

  return trimmed
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function getTierBadgeVariant(tier) {
  const raw = typeof tier === "string"
    ? tier
    : (tier?.label || tier?.id || tier?.name || "");
  const lower = String(raw).toLowerCase();
  if (!lower) return "default";
  if (lower.includes("ultra") || lower.includes("max") || lower.includes("pro+") || lower.includes("power")) {
    return "primary";
  }
  if (lower.includes("trial")) return "warning";
  if (
    lower.includes("pro") ||
    lower.includes("plus") ||
    lower.includes("standard") ||
    lower.includes("team") ||
    lower.includes("enterprise") ||
    lower.includes("business") ||
    lower.includes("individual") ||
    lower.includes("paid") ||
    lower.includes("established")
  ) {
    return "info";
  }
  if (lower.includes("free") || lower.includes("new")) return "success";
  return "default";
}

export function extractConnectionTier(connection) {
  if (!connection || typeof connection !== "object") return null;
  const psd = connection.providerSpecificData || {};

  for (const key of TIER_KEYS) {
    const val = psd[key] ?? connection[key];
    if (typeof val === "string" && val.trim()) {
      const id = val.trim();
      const label = formatTierLabel(id);
      if (label) return { id, name: id, label };
    }
  }
  return null;
}

export function resolveAntigravityTier(sub) {
  if (!sub || typeof sub !== "object") return null;
  const currentTierId = sub?.currentTier?.id ?? null;
  const currentTierName = sub?.currentTier?.name ?? null;
  const paidTierId = sub?.paidTier?.id ?? null;
  const paidTierName = sub?.paidTier?.name ?? null;

  if (!currentTierId && !currentTierName && !paidTierId && !paidTierName) {
    return null;
  }

  const cLower = `${currentTierId || ""} ${currentTierName || ""}`.toLowerCase();
  const pLower = `${paidTierId || ""} ${paidTierName || ""}`.toLowerCase();

  let label = null;
  if (cLower.includes("ultra")) {
    label = "Ultra";
  } else if (currentTierId === "g1-pro-tier-standard") {
    label = "Standard / Pro";
  } else if (currentTierId === "standard-tier") {
    label = "Standard";
  } else if (cLower.includes("pro")) {
    label = "Pro";
  } else if (currentTierId === "free-tier" && pLower.includes("ultra")) {
    label = "Free (G1 Ultra Trial)";
  } else if (currentTierId === "free-tier" && pLower.includes("pro")) {
    label = "Free (G1 Pro Trial)";
  } else if (currentTierId === "free-tier") {
    label = "Free";
  } else {
    label =
      formatTierLabel(currentTierName || currentTierId) ||
      formatTierLabel(paidTierName || paidTierId);
  }

  return {
    id: currentTierId || paidTierId,
    name: currentTierName || paidTierName,
    label,
    paidTierId,
    paidTierName,
  };
}

export function decodeJwtPlanTier(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64.padEnd(Math.ceil(b64.length / 4) * 4, "=");
    const json = typeof Buffer !== "undefined"
      ? Buffer.from(padded, "base64").toString("utf8")
      : atob(padded);
    const payload = JSON.parse(json);
    const authClaim = payload["https://api.openai.com/auth"] || {};
    const raw =
      authClaim.chatgpt_plan_type ||
      payload.chatgpt_plan_type ||
      payload.plan_type ||
      payload.subscription_tier ||
      payload.tier;
    if (typeof raw !== "string" || !raw.trim()) return null;
    const id = raw.trim();
    const label = formatTierLabel(id);
    return label ? { id, name: id, label } : null;
  } catch {
    return null;
  }
}
