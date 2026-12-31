import {
  OPENFERENCE_CHAT_COMPLETIONS_URL,
  OPENFERENCE_DEVICE_CODE_URL,
  OPENFERENCE_MODELS_URL,
  OPENFERENCE_OAUTH_CLIENT_ID,
  OPENFERENCE_OAUTH_SCOPE,
  OPENFERENCE_PORTAL_BASE_URL,
  OPENFERENCE_TOKEN_URL,
  OPENFERENCE_USER_AGENT,
} from "../../services/openference.js";

const openference = {
  id: "openference",
  priority: 63,
  hasFree: true,
  alias: "of",
  aliases: ["openference-ai", "openference-pi"],
  uiAlias: "of",
  display: {
    name: "Openference",
    icon: "hub",
    color: "#10B981",
    textIcon: "OF",
    website: OPENFERENCE_PORTAL_BASE_URL,
    notice: {
      text: "OAuth Device Code or API key ($0/token models DeepSeek-V4.1-Flash-1214-Free & Qwen4-35B-A3B-Uncensored-Free require >$1 wallet balance on Openference).",
      signupUrl: OPENFERENCE_PORTAL_BASE_URL,
      apiKeyUrl: `${OPENFERENCE_PORTAL_BASE_URL}/app/settings/api-keys`,
    },
  },
  category: "freeTier",
  authType: "oauth",
  authModes: ["oauth", "apikey"],
  hasOAuth: true,
  transport: {
    baseUrl: OPENFERENCE_CHAT_COMPLETIONS_URL,
    format: "openai",
    thinkingFormat: "openai",
    headers: {
      "User-Agent": OPENFERENCE_USER_AGENT,
    },
    auth: {
      combined: true,
      header: "Authorization",
      scheme: "bearer",
    },
  },
  oauth: {
    clientId: OPENFERENCE_OAUTH_CLIENT_ID,
    portalBaseUrl: OPENFERENCE_PORTAL_BASE_URL,
    deviceCodeUrl: OPENFERENCE_DEVICE_CODE_URL,
    tokenUrl: OPENFERENCE_TOKEN_URL,
    scope: OPENFERENCE_OAUTH_SCOPE,
    userAgent: OPENFERENCE_USER_AGENT,
  },
  models: [
    { id: "DeepSeek-V4.1-Flash-1214-Free", name: "DeepSeek V4.1 Flash 1214 (Free)", contextLength: 1048576, maxOutput: 384000, isFree: true, vision: true },
    { id: "Qwen4-35B-A3B-Uncensored-Free", name: "Qwen4 35B A3B Uncensored (Free)", contextLength: 524288, maxOutput: 65536, isFree: true, vision: true },
    { id: "DeepSeek-V4.1-Flash-1214", name: "DeepSeek V4.1 Flash 1214", contextLength: 1048576, maxOutput: 384000, isFree: false, vision: true },
    { id: "DeepSeek-V4.1-Flash-1214-Uncensored", name: "DeepSeek V4.1 Flash 1214 Uncensored", contextLength: 1048576, maxOutput: 384000, isFree: false, vision: true },
    { id: "DeepSeek-V4-Pro-0813", name: "DeepSeek V4 Pro 0813", contextLength: 655360, maxOutput: 384000, isFree: false, vision: false },
    { id: "GLM-5.3-Flash", name: "GLM 5.3 Flash", contextLength: 1048576, maxOutput: 128000, isFree: false, vision: true },
    { id: "GLM-5.3", name: "GLM 5.3", contextLength: 524288, maxOutput: 128000, isFree: false, vision: false },
    { id: "GLM-5.4", name: "GLM 5.4", contextLength: 1048576, maxOutput: 128000, isFree: false, vision: true },
    { id: "GLM-5.4-Uncensored", name: "GLM 5.4 Uncensored", contextLength: 1048576, maxOutput: 128000, isFree: false, reasoning: true, vision: true },
    { id: "Kimi K3", name: "Kimi K3", contextLength: 1048576, maxOutput: 131072, isFree: false, vision: true },
  ],
  serviceKinds: ["llm", "imageToText"],
  modelsFetcher: { url: OPENFERENCE_MODELS_URL, type: "openference" },
  passthroughModels: true,
  features: {
    usage: true,
  },
};

export default openference;
