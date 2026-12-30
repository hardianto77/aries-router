export default {
  id: "freepi",
  priority: 85,
  alias: "fp",
  aliases: ["freepi", "free-pi"],
  uiAlias: "fp",
  display: {
    name: "FreePI",
    icon: "auto_awesome",
    color: "#3B82F6",
    textIcon: "FP",
    website: "https://freepi.ai",
    notice: {
      signupUrl: "https://freepi.ai",
      apiKeyUrl: "https://freepi.ai/dashboard/api",
    },
  },
  category: "oauth",
  authModes: ["oauth", "apikey"],
  hasOAuth: true,
  hasFree: true,
  features: {
    usage: true,
  },
  modelsFetcher: {
    url: "https://api.freepi.ai/client-version",
    type: "freepi",
  },
  transport: {
    baseUrl: "https://api.freepi.ai/v1/chat/completions",
    // No GET validateUrl on purpose: /me and /me/stats reject CLI tokens with 401
    // "invalid or expired token" even when chat completions succeed (verified), so
    // any GET-based probe marks a healthy account dead. Validation is a 1-token
    // completion in app/api/providers/[id]/test/testUtils.js.
    headers: {
      "x-client-version": process.env.FREEPI_CLI_VERSION || "0.6.45",
    },
  },
  oauth: {
    deviceUrl: "https://api.freepi.ai/auth/github/device",
    consentUrl: "https://api.freepi.ai/auth/consent",
    tokenUrl: "https://api.freepi.ai/auth/token",
    userInfoUrl: "https://api.freepi.ai/me/stats",
  },
  // All 36 FreePI models (Free + Pro) synced from https://api.freepi.ai/client-version.
  // Non-native-vision models are automatically bridged via FreePI vision + local OCR.
  models: [
    // Free-unlimited & Free daily credits tier
    { id: "particle", name: "Particle-1", isFree: true, access: "free_unlimited", vision: true, nativeVision: true, reasoning: true, contextLength: 850000, maxOutput: 65536 },
    { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", isFree: true, access: "free", vision: true, nativeVision: true, reasoning: true, contextLength: 1048576, maxOutput: 32768 },
    { id: "glm-5.3-flash", name: "GLM 5.3 Flash", isFree: true, access: "free", vision: true, nativeVision: true, reasoning: true, contextLength: 1048576, maxOutput: 131072 },
    { id: "hy4-flash", name: "Hy4 Flash", isFree: true, access: "free", vision: true, nativeVision: true, reasoning: true, contextLength: 1048576, maxOutput: 32768 },
    { id: "qwen3.7-flash", name: "Qwen 3.7 Flash", isFree: true, access: "free", vision: true, nativeVision: true, reasoning: true, contextLength: 217000, maxOutput: 131072 },
    { id: "deepseek-v4-flash", name: "DeepSeek V4 Flash", isFree: true, access: "free", vision: true, nativeVision: false, reasoning: true },
    { id: "savant-1.4", name: "Savant 1.4", isFree: true, access: "free", vision: true, nativeVision: false, reasoning: true },
    { id: "gpt-oss-20b", name: "GPT-OSS 20B", isFree: true, access: "free", vision: true, nativeVision: false, reasoning: true, contextLength: 131072, maxOutput: 32768 },
    { id: "ling-3.1-flash", name: "Ling 3.1 Flash", isFree: true, access: "free", vision: true, nativeVision: false, reasoning: true, contextLength: 1048576, maxOutput: 262144 },
    { id: "solar-mini-4", name: "Solar Mini 4", isFree: true, access: "free", vision: true, nativeVision: false, reasoning: true, contextLength: 524288, maxOutput: 131072 },
    // Pro / premium credits tier
    { id: "claude-opus-5.6", name: "Claude Opus 5.6", isFree: false, access: "premium_only", vision: true, nativeVision: true, reasoning: true, contextLength: 1000000, maxOutput: 128000 },
    { id: "claude-sonnet-5.6", name: "Claude Sonnet 5.6", isFree: false, access: "premium_only", vision: true, nativeVision: true, reasoning: true, contextLength: 1000000, maxOutput: 128000 },
    { id: "deepseek-v4.1-flash-1017-ultrafast", name: "DeepSeek V4.1 Flash 600tps", isFree: false, access: "premium_only", vision: true, nativeVision: true, reasoning: true },
    { id: "gemini-4-carbon", name: "Gemini 4 Carbon", isFree: false, access: "premium_only", vision: true, nativeVision: true, reasoning: true, contextLength: 1048576, maxOutput: 32768 },
    { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", isFree: false, access: "premium_only", vision: true, nativeVision: true, reasoning: true, contextLength: 1048576, maxOutput: 65536 },
    { id: "gemini-4-neon", name: "Gemini 4 Neon", isFree: false, access: "premium_only", vision: true, nativeVision: true, reasoning: true, contextLength: 1048576, maxOutput: 65536 },
    { id: "glm-5.4", name: "GLM 5.4", isFree: false, access: "premium_only", vision: true, nativeVision: true, reasoning: true, contextLength: 1048576, maxOutput: 131072 },
    { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", isFree: false, access: "premium_only", vision: true, nativeVision: true, reasoning: true, contextLength: 231000, maxOutput: 128000 },
    { id: "gpt-6.3-astra", name: "GPT-6.3 Astra", isFree: false, access: "premium_only", vision: true, nativeVision: true, reasoning: true, contextLength: 1050000, maxOutput: 128000 },
    { id: "inkling-2-mini", name: "Inkling 2 Mini", isFree: false, access: "premium_only", vision: true, nativeVision: true, reasoning: true, contextLength: 1048576, maxOutput: 65536 },
    { id: "kimi-k3.1-pro", name: "Kimi K3.1 Pro", isFree: false, access: "premium_only", vision: true, nativeVision: true, reasoning: true, contextLength: 1048576, maxOutput: 943718 },
    { id: "mimo-v2.6-flash", name: "MiMo V2.6 Flash", isFree: false, access: "premium_only", vision: true, nativeVision: true, reasoning: true, contextLength: 1048576, maxOutput: 131072 },
    { id: "mistral-5-flash", name: "Mistral 5 Flash", isFree: false, access: "premium_only", vision: true, nativeVision: true, reasoning: true, contextLength: 1048576, maxOutput: 262144 },
    { id: "mistral-5-nano", name: "Mistral 5 Nano", isFree: false, access: "premium_only", vision: true, nativeVision: true, reasoning: true, contextLength: 1048576, maxOutput: 262144 },
    { id: "qwen4-35b-a3b", name: "Qwen 4 35B A3B", isFree: false, access: "premium_only", vision: true, nativeVision: true, reasoning: true, contextLength: 1048576, maxOutput: 32768 },
    { id: "amazon-ergo-1.0", name: "Amazon Ergo 1.0", isFree: false, access: "premium_only", vision: true, nativeVision: false, reasoning: true, contextLength: 1048576, maxOutput: 131072 },
    { id: "deepseek-v4.1-flash-abliterated", name: "DeepSeek V4.1 Flash Abliterated", isFree: false, access: "premium_only", vision: true, nativeVision: false, reasoning: true },
    { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", isFree: false, access: "premium_only", vision: true, nativeVision: false, reasoning: true },
    { id: "gemma-4-uncensored", name: "Gemma 4 Uncensored", isFree: false, access: "premium_only", vision: true, nativeVision: false, reasoning: true },
    { id: "glm-4.7-flash-heretic", name: "GLM 4.7 Flash Heretic", isFree: false, access: "premium_only", vision: true, nativeVision: false, reasoning: true },
    { id: "qwen3.5-35b-darkbloom", name: "Qwen3.5 35B (Darkbloom)", isFree: false, access: "premium_only", vision: true, nativeVision: false, reasoning: true, contextLength: 262144, maxOutput: 32768 },
    { id: "qwen3.6-plus-uncensored", name: "Qwen 3.6 Plus Uncensored", isFree: false, access: "premium_only", vision: true, nativeVision: false, reasoning: true },
    { id: "solar-pro-4", name: "Solar Pro 4", isFree: false, access: "premium_only", vision: true, nativeVision: false, reasoning: true, contextLength: 524288, maxOutput: 131072 },
    { id: "abliterated-large-flash", name: "Abliterated Large Flash", isFree: false, access: "premium_only", vision: true, nativeVision: false, reasoning: true },
    { id: "abliterated-large-v2", name: "Abliterated Large V2", isFree: false, access: "premium_only", vision: true, nativeVision: false, reasoning: true },
    { id: "ultra-ultra-fast-credits", name: "Ultra Ultra Fast (credits)", isFree: false, access: "premium_only", vision: true, nativeVision: false, reasoning: true },
    { id: "uncensored-1.2", name: "Uncensored 1.2", isFree: false, access: "premium_only", vision: true, nativeVision: false, reasoning: true },
    { id: "ling-3.0-flash", name: "Ling 3.0 Flash", isFree: false, access: "legacy", vision: true, nativeVision: false, reasoning: true, unavailable: true },
  ],
};
