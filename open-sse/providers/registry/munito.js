import {
  MUNITO_CHAT_URL,
  MUNITO_MODELS_URL,
} from "../../services/freeApiProviders.js";

const munito = {
  id: "munito",
  priority: 60,
  hasFree: true,
  alias: "mn",
  aliases: ["munito-ai"],
  uiAlias: "mn",
  display: {
    name: "Munito AI",
    icon: "speed",
    color: "#F59E0B",
    textIcon: "MN",
    website: "https://munito.ai",
    notice: {
      text: "Permanent free tier (no CC): 2M tokens/day each on deepseek-v4.1-flash-1017, deepseek-v4.1-flash-1017-abliterated, deepseek-v4.1-flash-1214.",
      signupUrl: "https://munito.ai",
      apiKeyUrl: "https://munito.ai",
    },
  },
  category: "freeTier",
  authType: "apikey",
  authModes: ["apikey"],
  transport: {
    baseUrl: MUNITO_CHAT_URL,
    format: "openai",
    thinkingFormat: "openai",
    auth: { combined: true, header: "Authorization", scheme: "bearer" },
  },
  models: [
    { id: "deepseek-ai/deepseek-v4.1-flash-1017", name: "DeepSeek V4.1 Flash 1017 (2M/day Free)", contextLength: 1000000, isFree: true },
    { id: "munito/deepseek-v4.1-flash-1017-abliterated", name: "DeepSeek V4.1 Flash 1017 Abliterated (2M/day Free)", contextLength: 1000000, isFree: true },
    { id: "deepseek-ai/deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash 1214", contextLength: 1000000, isFree: true },
    { id: "google/gemma-4-12b", name: "Gemma 4 12B", contextLength: 32768, isFree: true },
    { id: "thinkingmachines/inkling-2-mini", name: "Inkling 2 Mini", isFree: true },
  ],
  serviceKinds: ["llm"],
  modelsFetcher: { url: MUNITO_MODELS_URL, type: "munito" },
  passthroughModels: true,
};

export default munito;
