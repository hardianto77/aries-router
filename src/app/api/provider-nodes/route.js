import { NextResponse } from "next/server";
import { createProviderNode, getProviderNodes, updateProviderNode, getProviderNodeById, getProviderConnections, updateProviderConnection } from "@/models";
import { OPENAI_COMPATIBLE_PREFIX, ANTHROPIC_COMPATIBLE_PREFIX, CUSTOM_EMBEDDING_PREFIX } from "@/shared/constants/providers";
import { generateId } from "@/shared/utils";
import { normalizeLogo } from "@/shared/utils/providerLogo";

export const dynamic = "force-dynamic";

const OPENAI_COMPATIBLE_DEFAULTS = {
 baseUrl: "https://api.openai.com/v1",
};

const ANTHROPIC_COMPATIBLE_DEFAULTS = {
 baseUrl: "https://api.anthropic.com/v1",
};

const CUSTOM_EMBEDDING_DEFAULTS = {
 baseUrl: "https://api.openai.com/v1",
};

const NODE_ENDPOINT_SUFFIXES = {
 "openai-compatible": ["/chat/completions", "/responses"],
 "anthropic-compatible": ["/messages"],
 "custom-embedding": ["/embeddings"],
};

function sanitizePrefix(value) {
 return (typeof value === "string" ? value : "").trim().replace(/^\/+|\/+$/g, "");
}

function sanitizeBaseUrl(value, fallback, suffixes = []) {
 let normalized = (typeof value === "string" && value.trim() ? value.trim() : fallback).replace(/\/+$/, "");
 for (const suffix of suffixes) {
  if (normalized.toLowerCase().endsWith(suffix)) {
   normalized = normalized.slice(0, -suffix.length).replace(/\/+$/, "");
   break;
  }
 }
 return normalized;
}

function isHttpUrl(value) {
 try {
  const parsed = new URL(value);
  return parsed.protocol === "http:" || parsed.protocol === "https:";
 } catch {
  return false;
 }
}

// GET /api/provider-nodes - List all provider nodes
export async function GET() {
 try {
 const nodes = await getProviderNodes();
 return NextResponse.json({ nodes });
 } catch (error) {
 console.log("Error fetching provider nodes:", error);
 return NextResponse.json({ error: "Failed to fetch provider nodes" }, { status: 500 });
 }
}

// POST /api/provider-nodes - Create provider node
export async function POST(request) {
 try {
 const body = await request.json();
 const { name, prefix, apiType, baseUrl, type, brand, logo, quotaEnabled, quotaPath } = body;


 const cleanName = typeof name === "string" ? name.trim() : "";
 const cleanPrefix = sanitizePrefix(prefix);

 if (!cleanName) {
 return NextResponse.json({ error: "Name is required" }, { status: 400 });
 }

 if (!cleanPrefix) {
 return NextResponse.json({ error: "Prefix is required" }, { status: 400 });
 }

 const normalizedLogo = normalizeLogo(logo);
 if (normalizedLogo === undefined) {
   return NextResponse.json({ error: "Logo must be a small PNG, JPEG, WebP or GIF data URL" }, { status: 400 });
 }
    let normalizedQuotaPath = "/credits";
    if (typeof quotaPath === "string" && quotaPath.trim()) {
      normalizedQuotaPath = quotaPath.trim();
      if (!/^https?:\/\//i.test(normalizedQuotaPath) && !normalizedQuotaPath.startsWith("/")) {
        normalizedQuotaPath = `/${normalizedQuotaPath}`;
      }
    }

 // Determine type. An explicit type is required: silently defaulting an
 // omitted type to openai-compatible created phantom "OpenAI Compatible"
 // nodes from callers that never meant to add one.
 const nodeType = type;
 const VALID_NODE_TYPES = new Set(["openai-compatible", "anthropic-compatible", "custom-embedding"]);
 if (!nodeType || !VALID_NODE_TYPES.has(nodeType)) {
 return NextResponse.json({ error: "Provider node type is required" }, { status: 400 });
 }

 // A provider node must not silently duplicate another one. Retries and
 // double submits used to insert a second node with a fresh id because only
 // the id was unique, so nodes with the same name or prefix piled up.
 const existingNodes = await getProviderNodes();
 if (existingNodes.some((n) => sanitizePrefix(n.prefix).toLowerCase() === cleanPrefix.toLowerCase())) {
 return NextResponse.json({ error: "A provider with this prefix already exists" }, { status: 409 });
 }
 if (existingNodes.some((n) => n.name?.trim().toLowerCase() === cleanName.toLowerCase())) {
 return NextResponse.json({ error: "A provider with this name already exists" }, { status: 409 });
 }

 const defaultsMap = {
  "openai-compatible": OPENAI_COMPATIBLE_DEFAULTS.baseUrl,
  "anthropic-compatible": ANTHROPIC_COMPATIBLE_DEFAULTS.baseUrl,
  "custom-embedding": CUSTOM_EMBEDDING_DEFAULTS.baseUrl,
 };
 const sanitizedBaseUrl = sanitizeBaseUrl(
  baseUrl,
  defaultsMap[nodeType],
  NODE_ENDPOINT_SUFFIXES[nodeType] || []
 );
 if (!isHttpUrl(sanitizedBaseUrl)) {
 return NextResponse.json({ error: "Base URL must be a valid http:// or https:// URL" }, { status: 400 });
 }

 if (nodeType === "openai-compatible") {
 if (!apiType || !["chat", "responses"].includes(apiType)) {
 return NextResponse.json({ error: "Invalid OpenAI compatible API type" }, { status: 400 });
 }

 const node = await createProviderNode({
 id: `${OPENAI_COMPATIBLE_PREFIX}${apiType}-${generateId()}`,
 type: "openai-compatible",
 prefix: cleanPrefix,
 apiType,
 baseUrl: sanitizedBaseUrl,
 name: cleanName,
 brand,
 logo: normalizedLogo,
 quotaEnabled: quotaEnabled === true,
 quotaPath: normalizedQuotaPath,
 });
 return NextResponse.json({ node }, { status: 201 });
 }

 if (nodeType === "custom-embedding") {
 const node = await createProviderNode({
 id: `${CUSTOM_EMBEDDING_PREFIX}${generateId()}`,
 type: "custom-embedding",
 prefix: cleanPrefix,
 baseUrl: sanitizedBaseUrl,
 name: cleanName,
 brand,
 logo: normalizedLogo,
 });
 return NextResponse.json({ node }, { status: 201 });
 }

 if (nodeType === "anthropic-compatible") {
 const node = await createProviderNode({
 id: `${ANTHROPIC_COMPATIBLE_PREFIX}${generateId()}`,
 type: "anthropic-compatible",
 prefix: cleanPrefix,
 baseUrl: sanitizedBaseUrl,
 name: cleanName,
 brand,
 logo: normalizedLogo,
 quotaEnabled: quotaEnabled === true,
 quotaPath: normalizedQuotaPath,
 });
 return NextResponse.json({ node }, { status: 201 });
 }

 return NextResponse.json({ error: "Invalid provider node type" }, { status: 400 });
 } catch (error) {
 console.log("Error creating provider node:", error);
 return NextResponse.json({ error: "Failed to create provider node" }, { status: 500 });
 }
}

// PATCH /api/provider-nodes - Update provider node (prefix, name, baseUrl)
export async function PATCH(request) {
 try {
 const body = await request.json();
 const { id, ...updateData } = body;
 if (!id) {
 return NextResponse.json({ error: "Node ID is required" }, { status: 400 });
 }
 const existing = await getProviderNodeById(id);
 if (!existing) {
 return NextResponse.json({ error: "Node not found" }, { status: 404 });
 }
 // Sanitize prefix
 if (updateData.prefix !== undefined) {
 updateData.prefix = updateData.prefix.trim().replace(/^\/+|\/+$/g, "");
 }
 // Sanitize baseUrl
 if (updateData.baseUrl !== undefined) {
 updateData.baseUrl = updateData.baseUrl.trim().replace(/\/+$/, "");
 }
 // Custom logo: "" clears it, an unusable value is refused
 if (updateData.logo !== undefined) {
   const logoValue = normalizeLogo(updateData.logo);
   if (logoValue === undefined) {
     return NextResponse.json({ error: "Logo must be a small PNG, JPEG, WebP or GIF data URL" }, { status: 400 });
   }
   updateData.logo = logoValue;
 }
 const updated = await updateProviderNode(id, updateData);
 // Also update prefix on all connections that reference this node
 if (updateData.prefix) {
   const connections = await getProviderConnections({ provider: id });
   for (const conn of connections) {
     await updateProviderConnection(conn.id, {
       ...conn,
       providerSpecificData: {
         ...(conn.providerSpecificData || {}),
         prefix: updateData.prefix,
       },
     });
   }
 }
 return NextResponse.json({ node: updated });
 } catch (error) {
 console.log("Error updating provider node:", error);
 return NextResponse.json({ error: "Failed to update provider node" }, { status: 500 });
 }
}
