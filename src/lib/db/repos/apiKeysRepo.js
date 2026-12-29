import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { keyAccessFromColumns, keyAccessToColumns } from "@/shared/utils/keyAccess.js";
import { KEY_ACCESS_UNRESTRICTED } from "@/shared/constants/keyAccess.js";
import { DEFAULT_PERMISSIONS } from "@/lib/auth/permissionPaths.js";
import {
  parseAllowedModels,
  matchesAllowedModels,
  applyModelChangesToAllowList,
} from "./allowedModels.js";

export { parseAllowedModels, matchesAllowedModels };

const rateLimits = {};

function getApiKeyColumns(db) {
  try {
    return new Set(db.all("PRAGMA table_info(apiKeys)").map((c) => c.name));
  } catch {
    return new Set(["id", "key", "name", "machineId", "isActive", "createdAt", "accessRestricted", "accessAllow"]);
  }
}

function allowedModelsToAccess(allowedModels) {
  const pats = parseAllowedModels(allowedModels);
  if (!pats || pats.length === 0) return { ...KEY_ACCESS_UNRESTRICTED, allow: [] };
  return { restricted: true, allow: pats };
}

function rowToKey(row) {
  if (!row) return null;
  const out = {
    id: row.id,
    key: row.key,
    name: row.name,
    machineId: row.machineId,
    isActive: row.isActive === 1 || row.isActive === true,
    createdAt: row.createdAt,
    access: keyAccessFromColumns(row.accessRestricted, row.accessAllow),
    allowedModels: row.allowedModels !== undefined && row.allowedModels !== null ? row.allowedModels : "*",
  };
  if (row.tokenLimit !== undefined) out.tokenLimit = Number(row.tokenLimit) || 0;
  if (row.usedTokens !== undefined) out.usedTokens = Number(row.usedTokens) || 0;
  if (row.resetInterval !== undefined) out.resetInterval = row.resetInterval || "never";
  if (row.lastResetAt !== undefined) out.lastResetAt = row.lastResetAt || null;
  if (row.rpmLimit !== undefined) out.rpmLimit = Number(row.rpmLimit) || 0;
  if (row.tpmLimit !== undefined) out.tpmLimit = Number(row.tpmLimit) || 0;
  if (row.ipWhitelist !== undefined) out.ipWhitelist = row.ipWhitelist || "";
  if (row.expiresAt !== undefined) out.expiresAt = row.expiresAt || null;
  if (row.systemPrompt !== undefined) out.systemPrompt = row.systemPrompt || "";
  if (row.permissions !== undefined) out.permissions = parsePermissions(row.permissions);
  if (row.createdBy !== undefined) out.createdBy = row.createdBy || "";
  if (row.limitKind !== undefined) out.limitKind = row.limitKind || "tokens";
  if (row.requestLimit !== undefined) out.requestLimit = Number(row.requestLimit) || 0;
  if (row.usedRequests !== undefined) out.usedRequests = Number(row.usedRequests) || 0;
  if (row.dailyCostLimit !== undefined) out.dailyCostLimit = Number(row.dailyCostLimit) || 0;
  if (row.costSpent !== undefined) out.costSpent = Number(row.costSpent) || 0;
  if (row.costDay !== undefined) out.costDay = row.costDay || "";
  return out;
}

export async function getApiKeys() {
  const db = await getAdapter();
  const rows = db.all("SELECT * FROM apiKeys ORDER BY createdAt ASC");
  return rows.map(rowToKey);
}

export async function getApiKeyById(id) {
  const db = await getAdapter();
  const row = db.get("SELECT * FROM apiKeys WHERE id = ?", [id]);
  return rowToKey(row);
}

// Used by the /v1 handlers to read the presented key access settings.
export async function getApiKeyByKey(key) {
  if (!key) return null;
  const db = await getAdapter();
  const row = db.get("SELECT * FROM apiKeys WHERE key = ?", [key]);
  return rowToKey(row);
}

export async function createApiKey(name, machineId, options = {}) {
  if (!machineId) throw new Error("machineId is required");
  const db = await getAdapter();
  const { generateApiKeyWithMachine } = await import("@/shared/utils/apiKey");
  const result = generateApiKeyWithMachine(machineId, options?.prefix || "sk-");
  const allowedModelsStr = String(options?.allowedModels || "*").trim() || "*";
  const access = options?.access || allowedModelsToAccess(allowedModelsStr);
  const cols = keyAccessToColumns(access);
  const permissionsObj = parsePermissions(options?.permissions);

  const apiKey = {
    id: uuidv4(),
    name,
    key: result.key,
    machineId,
    isActive: true,
    createdAt: new Date().toISOString(),
    tokenLimit: Number(options?.tokenLimit) || 0,
    usedTokens: 0,
    resetInterval: options?.resetInterval || "never",
    lastResetAt: null,
    allowedModels: allowedModelsStr,
    rpmLimit: Number(options?.rpmLimit) || 0,
    tpmLimit: Number(options?.tpmLimit) || 0,
    dailyCostLimit: Number(options?.dailyCostLimit) || 0,
    requestLimit: Number(options?.requestLimit) || 0,
    usedRequests: 0,
    limitKind: options?.limitKind === "cost" || options?.limitKind === "requests" ? options.limitKind : "tokens",
    expiresAt: options?.expiresAt || null,
    systemPrompt: options?.systemPrompt || "",
    permissions: permissionsObj,
    createdBy: options?.createdBy || "",
    access,
  };

  const tableCols = getApiKeyColumns(db);
  const candidateFields = {
    id: apiKey.id,
    key: apiKey.key,
    name: apiKey.name,
    machineId: apiKey.machineId,
    isActive: 1,
    createdAt: apiKey.createdAt,
    tokenLimit: apiKey.tokenLimit,
    usedTokens: 0,
    resetInterval: apiKey.resetInterval,
    lastResetAt: null,
    allowedModels: allowedModelsStr,
    rpmLimit: apiKey.rpmLimit,
    tpmLimit: apiKey.tpmLimit,
    dailyCostLimit: apiKey.dailyCostLimit,
    requestLimit: apiKey.requestLimit,
    usedRequests: 0,
    limitKind: apiKey.limitKind,
    expiresAt: apiKey.expiresAt,
    systemPrompt: apiKey.systemPrompt,
    permissions: JSON.stringify(permissionsObj),
    createdBy: apiKey.createdBy,
    accessRestricted: cols.accessRestricted,
    accessAllow: cols.accessAllow,
  };

  const insertCols = Object.keys(candidateFields).filter((c) => tableCols.has(c));
  const placeholders = insertCols.map(() => "?").join(", ");
  const values = insertCols.map((c) => candidateFields[c]);
  db.run("INSERT INTO apiKeys(" + insertCols.join(", ") + ") VALUES(" + placeholders + ")", values);

  return apiKey;
}

export async function updateApiKey(id, data) {
  const db = await getAdapter();
  let result = null;
  db.transaction(() => {
    const row = db.get("SELECT * FROM apiKeys WHERE id = ?", [id]);
    if (!row) return;
    const existing = rowToKey(row);
    const merged = { ...existing, ...data };
    if (data.allowedModels !== undefined && data.access === undefined && data.accessRestricted === undefined && data.accessAllow === undefined) {
      merged.access = allowedModelsToAccess(data.allowedModels);
    }
    const cols = keyAccessToColumns(merged.access);
    const tableCols = getApiKeyColumns(db);
    const candidateFields = {
      key: merged.key,
      name: merged.name,
      machineId: merged.machineId,
      isActive: merged.isActive ? 1 : 0,
      accessRestricted: cols.accessRestricted,
      accessAllow: cols.accessAllow,
    };
    if (data.allowedModels !== undefined) candidateFields.allowedModels = String(data.allowedModels ?? "*").trim() || "*";
    if (data.tokenLimit !== undefined) candidateFields.tokenLimit = Number(data.tokenLimit) || 0;
    if (data.usedTokens !== undefined) candidateFields.usedTokens = Number(data.usedTokens) || 0;
    if (data.resetInterval !== undefined) candidateFields.resetInterval = data.resetInterval || "never";
    if (data.lastResetAt !== undefined) candidateFields.lastResetAt = data.lastResetAt || null;
    if (data.rpmLimit !== undefined) candidateFields.rpmLimit = Number(data.rpmLimit) || 0;
    if (data.tpmLimit !== undefined) candidateFields.tpmLimit = Number(data.tpmLimit) || 0;
    if (data.requestLimit !== undefined) candidateFields.requestLimit = Number(data.requestLimit) || 0;
    if (data.limitKind !== undefined) candidateFields.limitKind = data.limitKind === "cost" || data.limitKind === "requests" ? data.limitKind : "tokens";
    if (data.dailyCostLimit !== undefined) candidateFields.dailyCostLimit = Number(data.dailyCostLimit) || 0;
    if (data.expiresAt !== undefined) candidateFields.expiresAt = data.expiresAt || null;
    if (data.systemPrompt !== undefined) candidateFields.systemPrompt = data.systemPrompt || "";
    if (data.permissions !== undefined) candidateFields.permissions = JSON.stringify(parsePermissions(data.permissions));

    const updateCols = Object.keys(candidateFields).filter((c) => tableCols.has(c));
    const setSql = updateCols.map((c) => c + " = ?").join(", ");
    const values = [...updateCols.map((c) => candidateFields[c]), id];
    db.run("UPDATE apiKeys SET " + setSql + " WHERE id = ?", values);
    result = rowToKey(db.get("SELECT * FROM apiKeys WHERE id = ?", [id]));
  });
  return result;
}

export async function deleteApiKey(id) {
  const db = await getAdapter();
  const res = db.run("DELETE FROM apiKeys WHERE id = ?", [id]);
  return (res?.changes ?? 0) > 0;
}

// Allowed-model patterns of a key, or null when the key may use every model.
// Backed by the per-key access columns (accessRestricted + accessAllow JSON list);
// the /v1/models listing reads these through getAllowedModelsOfKey.
export async function getAllowedModelsOfKey(key) {
  const raw = typeof key === "string" ? key.trim() : "";
  if (!raw) return null;
  try {
    const db = await getAdapter();
    const row = db.get("SELECT accessRestricted, accessAllow, allowedModels FROM apiKeys WHERE key = ?", [raw]);
    if (!row) return null;
    const access = keyAccessFromColumns(row.accessRestricted, row.accessAllow);
    if (access.allow.length) return access.allow;
    return parseAllowedModels(row.allowedModels);
  } catch {
    return null;
  }
}

export async function validateApiKey(key) {
  const db = await getAdapter();
  const row = db.get("SELECT isActive FROM apiKeys WHERE key = ?", [key]);
  if (!row) return false;
  return row.isActive === 1 || row.isActive === true;
}

// Restored from d915f17c (lost in keyAccess rewrite)
export async function reconcileAllowedModels({ removed = [], renamed = {} } = {}) {
  if (!removed.length && !Object.keys(renamed).length) {
    return { updated: 0, emptied: [] };
  }
  try {
    const keys = await getApiKeys();
    let updated = 0;
    const emptied = [];

    for (const key of keys) {
      const result = applyModelChangesToAllowList(key.allowedModels, { removed, renamed });
      if (result.emptied) { emptied.push(key.name || key.id); continue; }
      if (!result.changed) continue;
      await updateApiKey(key.id, { allowedModels: result.value });
      updated++;
    }
    return { updated, emptied };
  } catch (err) {
    console.error("[reconcileAllowedModels] failed to follow model change:", err);
    return { updated: 0, emptied: [] };
  }
}

export function recordApiKeyUsageInWindow(key, tokens = 0) {
  if (!key) return;
  const now = Date.now();
  if (!rateLimits[key]) rateLimits[key] = [];
  rateLimits[key].push({ ts: now, tokens: tokens || 0 });
}

export function parsePermissions(permStr) {
  if (!permStr) return { ...DEFAULT_PERMISSIONS };
  if (typeof permStr === "object") return permStr;
  try {
    return JSON.parse(permStr);
  } catch {
    return { ...DEFAULT_PERMISSIONS };
  }
}

export function utcDayKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}
