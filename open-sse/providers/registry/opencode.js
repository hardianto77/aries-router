export default {
  id: "opencode",
  priority: 40,
  hasFree: true,
  alias: "oc",
  aliases: ["opencode"],
  uiAlias: "oc",
  display: {
    name: "OpenCode Free",
    icon: "terminal",
    color: "#E87040",
    textIcon: "OC",
  },
  category: "free",
  noAuth: true,
  transport: {
    baseUrl: "https://opencode.ai",
    headers: {
      "x-opencode-client": "desktop",
    },
    forceStream: true,
    noAuth: true,
    // Zen reasoning models reject multi-turn history whose assistant messages
    // carry no reasoning_content (400 missing_required_parameter), and the
    // response pipeline strips the field before it reaches the client, so the
    // echo can never come from the client. Inject a placeholder instead.
    reasoningInject: {
      scope: "all",
    },
    quirks: {
      forceAutoToolChoiceModels: ["muse-spark-1.3-contributor-free"],
      // The free lane's MiMo route (OpenRouter-backed) streams thinking as
      // `reasoning` + `reasoning_details[]`, not reasoning_content. stream.js lifts
      // the alias into reasoning_content for OpenAI-shaped clients; every other
      // model on the lane already emits reasoning_content, so the lift is a no-op.
      reasoningAliasFields: true,
    },
  },
  models: [
    // Endpoint formats differ per model, so declare non-chat models explicitly.
    { id: "deepseek-v4.1-flash-free", name: "DeepSeek V4.1 Flash Free", isFree: true },
    { id: "big-pickle", name: "Big Pickle Free", isFree: true },
    { id: "mimo-v2.6-flash-free", name: "MiMo-V2.6-Flash Free", isFree: true },
    { id: "iceman-free", name: "Iceman Free", isFree: true },
    { id: "nemotron-3.5-super-vl-free", name: "Nemotron 3.5 Super VL Free", isFree: true },
    { id: "nemotron-3.5-lightning-free", name: "Nemotron 3.5 Lightning Free", isFree: true },
    { id: "hy4-flash-free", name: "Hy4 Flash Free", isFree: true },
    { id: "subq-savant-1.4-free", name: "SubQ Savant 1.4 Free", isFree: true },
    { id: "muse-ember-1.1-free", name: "Muse Ember 1.1 Free", isFree: true },
    { id: "flint-v1.1-free", name: "Flint 1.1 Free", isFree: true },
    { id: "muse-spark-1.2-contributor-free", name: "Muse Spark 1.2 Contributor Free", targetFormat: "openai-responses", isFree: true },
    { id: "muse-spark-1.3-contributor-free", name: "Muse Spark 1.3 Contributor Free", targetFormat: "openai-responses", isFree: true },
    { id: "union-alpha", name: "Union Alpha Free", targetFormat: "claude", isFree: true },
    { id: "jev-1.13-free", name: "Jev 1.13 Free", kind: "systemone", isFree: true },
  ],
  serviceKinds: ["llm", "systemone"],
  systemoneConfig: {
    baseUrl: "https://opencode.ai/zen/v1/systemone",
    headers: {
      "x-opencode-client": "desktop",
      "User-Agent": "opencode/1.18.31",
    },
  },
  modelsFetcher: { url: "https://opencode.ai/zen/v1/models", type: "opencode-free" },
  passthroughModels: true,
};
