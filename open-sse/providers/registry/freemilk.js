// Metadata only: safe for client bundles (no node builtins or runtime secrets).
export default {
  id: "freemilk",
  priority: 86,
  alias: "fm",
  aliases: ["freemilk", "free-milk", "milq", "opencode-freemilk-auth"],
  uiAlias: "fm",
  display: {
    name: "FreeMilk (Milq)",
    icon: "local_drink",
    color: "#6366F1",
    textIcon: "FM",
    website: "https://github.com/PXIAOHE/opencode-freemilk-auth",
    notice: {
      apiKeyUrl: "https://github.com/PXIAOHE/opencode-freemilk-auth",
    },
  },
  category: "oauth",
  authModes: ["oauth", "apikey"],
  hasOAuth: false,
  hasFree: true,
  authHint: "Connect via freemilk-bridge (fmb_... or BRIDGE_API_KEY + Base URL) or import captured FreeMilk profiles.",
  features: {
    usage: true,
  },
  modelsFetcher: {
    url: "http://127.0.0.1:18611/v1/models",
    type: "freemilk",
  },
  transport: {
    baseUrl: "http://127.0.0.1:18611/v1/chat/completions",
    format: "openai",
    headers: {
      "User-Agent": "opencode-freemilk-auth/0.1.0",
    },
  },
  models: [
    {
      id: "opus-5.5",
      name: "FreeMilk opus-5.5",
      isFree: true,
      vision: true,
      reasoning: true,
      tools: true,
      contextLength: 200000,
      maxOutput: 32000,
    },
  ],
  passthroughModels: true,
};
