import {
  DLNEW_CHAT_URL,
  DLNEW_MODELS_URL,
} from "../../services/freeApiProviders.js";

const dlnew = {
  id: "dlnew",
  priority: 59,
  hasFree: true,
  alias: "dl",
  aliases: ["dl.new", "dl-new"],
  uiAlias: "dl",
  display: {
    name: "dl.new",
    icon: "hub",
    color: "#06B6D4",
    textIcon: "DL",
    website: "https://dl.new",
    notice: {
      text: "Permanent free plan (no CC): 10M tokens/week on deepseek/deepseek-v4.1-flash-1214 (1M context).",
      signupUrl: "https://dl.new/free",
      apiKeyUrl: "https://dl.new/keys",
    },
  },
  category: "freeTier",
  authType: "apikey",
  authModes: ["apikey"],
  transport: {
    baseUrl: DLNEW_CHAT_URL,
    format: "openai",
    thinkingFormat: "openai",
    auth: { combined: true, header: "Authorization", scheme: "bearer" },
  },
  models: [
    { id: "deepseek/deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash 1214 (10M/wk Free)", contextLength: 1000000, isFree: true },
  ],
  serviceKinds: ["llm"],
  modelsFetcher: { url: DLNEW_MODELS_URL, type: "bearer-openai" },
  passthroughModels: true,
};

export default dlnew;
