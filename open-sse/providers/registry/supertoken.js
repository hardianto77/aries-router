import {
  SUPERTOKEN_CHAT_URL,
  SUPERTOKEN_MODELS_URL,
} from "../../services/freeApiProviders.js";

const supertoken = {
  id: "supertoken",
  priority: 58,
  hasFree: true,
  alias: "stk",
  aliases: ["super-token", "std.ai.id"],
  uiAlias: "stk",
  display: {
    name: "SuperToken",
    icon: "bolt",
    color: "#10B981",
    textIcon: "ST",
    website: "https://std.ai.id",
    notice: {
      text: "Indonesian free-tier gateway (Google/Telegram login, no CC): daily quota on st/deepseek-v4.1-flash-free, st/deepseek-ai/DeepSeek-V4-Flash-0731-free, st/MiniMaxAI/MiniMax-M2.7:FREE.",
      signupUrl: "https://std.ai.id",
      apiKeyUrl: "https://std.ai.id/models",
    },
  },
  category: "freeTier",
  authType: "apikey",
  authModes: ["apikey"],
  transport: {
    baseUrl: SUPERTOKEN_CHAT_URL,
    format: "openai",
    thinkingFormat: "openai",
    auth: { combined: true, header: "Authorization", scheme: "bearer" },
  },
  models: [
    { id: "st/deepseek-v4.1-flash-free", name: "DeepSeek V4.1 Flash Free (1M)", contextLength: 1000000, isFree: true },
    { id: "st/zai-org/GLM-5.3-Flash:FREE", name: "GLM 5.3 Flash Free (Upstream Auth Issue)", contextLength: 1000000, isFree: false },
    { id: "st/deepseek-ai/DeepSeek-V4-Flash-0731-free", name: "DeepSeek V4 Flash 0731 Free (1M)", contextLength: 1000000, isFree: true },
    { id: "st/MiniMaxAI/MiniMax-M2.7:FREE", name: "MiniMax M2.7 Free", contextLength: 204800, isFree: true },
  ],
  serviceKinds: ["llm"],
  modelsFetcher: { url: SUPERTOKEN_MODELS_URL, type: "bearer-openai" },
  passthroughModels: true,
};

export default supertoken;
