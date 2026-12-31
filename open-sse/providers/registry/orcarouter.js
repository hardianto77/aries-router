import {
  ORCAROUTER_CHAT_COMPLETIONS_URL,
  ORCAROUTER_DEVICE_CODE_URL,
  ORCAROUTER_DEVICE_TOKEN_URL,
  ORCAROUTER_MODELS_URL,
  ORCAROUTER_OAUTH_CLIENT_ID,
  ORCAROUTER_OAUTH_SCOPE,
  ORCAROUTER_PORTAL_BASE_URL,
} from "../../services/orcarouter.js";

const orcarouter = {
  id: "orcarouter",
  priority: 62,
  hasFree: true,
  alias: "or",
  aliases: ["orca", "orca-router"],
  uiAlias: "or",
  display: {
    name: "OrcaRouter",
    icon: "hub",
    color: "#2563EB",
    textIcon: "OR2",
    website: ORCAROUTER_PORTAL_BASE_URL,
    notice: {
      text: "OAuth Device Code or API key ($0 models orcarouter/free, deepseek-v4.1-flash-1214-free, glm-5.3-flash-free require linking an established GitHub account or balance).",
      signupUrl: ORCAROUTER_PORTAL_BASE_URL,
      apiKeyUrl: `${ORCAROUTER_PORTAL_BASE_URL}/settings/keys`,
    },
  },
  category: "freeTier",
  authType: "oauth",
  authModes: ["oauth", "apikey"],
  hasOAuth: true,
  transport: {
    baseUrl: ORCAROUTER_CHAT_COMPLETIONS_URL,
    format: "openai",
    thinkingFormat: "openai",
    auth: {
      combined: true,
      header: "Authorization",
      scheme: "bearer",
    },
  },
  oauth: {
    clientId: ORCAROUTER_OAUTH_CLIENT_ID,
    portalBaseUrl: ORCAROUTER_PORTAL_BASE_URL,
    deviceCodeUrl: ORCAROUTER_DEVICE_CODE_URL,
    tokenUrl: ORCAROUTER_DEVICE_TOKEN_URL,
    scope: ORCAROUTER_OAUTH_SCOPE,
  },
  models: [
    { id: "orcarouter/free", name: "OrcaRouter Free Auto", isFree: true },
    { id: "deepseek/deepseek-v4.1-flash-1214-free", name: "DeepSeek: DeepSeek V4.1 Flash 1214 (Free)", contextLength: 1048576, isFree: true },
    { id: "z-ai/glm-5.3-flash-free", name: "Z.ai: GLM 5.3 Flash (Free)", contextLength: 1000000, isFree: true },
    { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek: DeepSeek V4.1 Flash", contextLength: 1048576, isFree: false },
    { id: "deepseek/deepseek-v4.1-flash-1017", name: "DeepSeek: DeepSeek V4.1 Flash 1017", contextLength: 1048576, isFree: false },
    { id: "deepseek/deepseek-v4.1-flash-1214", name: "DeepSeek: DeepSeek V4.1 Flash 1214", contextLength: 1048576, isFree: false },
    { id: "z-ai/glm-5.3", name: "Z.ai: GLM 5.3", contextLength: 1000000, isFree: false },
    { id: "z-ai/glm-5.3-flash", name: "Z.ai: GLM 5.3 Flash", contextLength: 1000000, isFree: false },
    { id: "z-ai/glm-5.4", name: "Z.ai: GLM 5.4", contextLength: 1048576, isFree: false },
    { id: "kimi/kimi-k3", name: "Moonshot: Kimi K3", contextLength: 1048576, isFree: false },
    { id: "kimi/kimi-k3.1-pro", name: "Moonshot: Kimi K3.1 Pro", contextLength: 1048576, isFree: false },
    { id: "kimi/kimi-k3.2-flash", name: "Moonshot: Kimi K3.2 Flash", contextLength: 1048576, isFree: false },
  ],
  serviceKinds: ["llm", "imageToText"],
  modelsFetcher: { url: ORCAROUTER_MODELS_URL, type: "orcarouter" },
  passthroughModels: true,
  features: {
    usage: true,
  },
};

export default orcarouter;
