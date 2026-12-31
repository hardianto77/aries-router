import {
  AETHERCOMPUTEE_CHAT_URL,
  AETHERCOMPUTEE_MODELS_URL,
} from "../../services/freeApiProviders.js";

const aethercomputee = {
  id: "aethercomputee",
  priority: 61,
  hasFree: true,
  alias: "ac",
  aliases: ["aether", "aether-computee"],
  uiAlias: "ac",
  display: {
    name: "AetherComputee",
    icon: "bolt",
    color: "#8B5CF6",
    textIcon: "AC",
    website: "https://www.aethercomputee.com",
    notice: {
      text: "50M tokens/month free (no CC): glm-5.3-flash, deepseek-v4.1-flash (unmetered free tier), glm-5.4 (1M/day free after Telegram verify).",
      signupUrl: "https://www.aethercomputee.com",
      apiKeyUrl: "https://www.aethercomputee.com",
    },
  },
  category: "freeTier",
  authType: "apikey",
  authModes: ["apikey"],
  transport: {
    baseUrl: AETHERCOMPUTEE_CHAT_URL,
    format: "openai",
    thinkingFormat: "openai",
    auth: { combined: true, header: "Authorization", scheme: "bearer" },
  },
  models: [
    { id: "glm-5.3-flash", name: "GLM 5.3 Flash (Free / Unmetered)", contextLength: 200000, maxOutput: 128000, isFree: true, vision: true },
    { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash (Free / Unmetered)", contextLength: 200000, maxOutput: 128000, isFree: true, vision: true },
    { id: "glm-5.4", name: "GLM 5.4 (1M/day Free)", contextLength: 200000, maxOutput: 128000, isFree: true },
    { id: "mimo-2.6-flash", name: "MiMo 2.6 Flash (Free / Unmetered)", contextLength: 200000, maxOutput: 128000, isFree: true, vision: true },
  ],
  serviceKinds: ["llm", "imageToText"],
  modelsFetcher: { url: AETHERCOMPUTEE_MODELS_URL, type: "aethercomputee" },
  passthroughModels: true,
};

export default aethercomputee;
