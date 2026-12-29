import { BaseExecutor } from "./base.js";
import { DefaultExecutor } from "./default.js";
import { AntigravityExecutor } from "./antigravity.js";
import { AzureExecutor } from "./azure.js";
import { ClaudeExecutor } from "./claude.js";
import { GeminiCLIExecutor } from "./gemini-cli.js";
import { GoogleAiPlanExecutor } from "./google-ai-plan.js";
import { MistralExecutor } from "./mistral.js";
import { GithubExecutor } from "./github.js";
import { IFlowExecutor } from "./iflow.js";
import { QoderExecutor } from "./qoder.js";
import { MinimaxCodeExecutor } from "./minimax-code.js";
import { KiroExecutor } from "./kiro.js";
import { KimchiExecutor } from "./kimchi.js";
import { KimiExecutor } from "./kimi.js";
import { CodexExecutor } from "./codex.js";
import { ChatGptExecutor } from "./chatgpt.js";
import { CursorExecutor } from "./cursor.js";
import { VertexExecutor } from "./vertex.js";
import { OpenCodeExecutor } from "./opencode.js";
import { OpenCodeGoExecutor } from "./opencode-go.js";
import { OpenCodeZenExecutor } from "./opencode-zen.js";
import { GrokCliExecutor } from "./grok-cli.js";
import { DeepSeekWebExecutor } from "./deepseek-web.js";
import { ArenaAIExecutor } from "./arena-ai.js";
import { GeminiWebExecutor } from "./gemini-web.js";
import { KimiWebExecutor } from "./kimi-web.js";
import { ChatGptWebExecutor } from "./chatgpt-web.js";
import { OllamaLocalExecutor } from "./ollama-local.js";
import { CommandCodeExecutor } from "./commandcode.js";
import { XiaomiTokenplanExecutor } from "./xiaomi-tokenplan.js";
import { XiaomiMimoExecutor } from "./xiaomi-mimo.js";
import { CodeBuddyExecutor } from "./codebuddy-cn.js";
import { CodeBuddyIntlExecutor } from "./codebuddy-intl.js";
import TraeExecutor from "./trae.js";
import ZedExecutor from "./zed.js";
import WindsurfExecutor from "./windsurf.js";
import { DevinCliExecutor } from "./devin-cli.js";
import { ZCodeExecutor } from "./zcode.js";
import { AdcodeExecutor } from "./adcode.js";
import { FreePiExecutor } from "./freepi.js";
import { VeniceExecutor } from "./venice.js";
import { AwsQuickExecutor } from "./aws-quick.js";
import { JetBrainsExecutor } from "./jetbrains.js";
import { GptMeExecutor } from "./gptme.js";
import { KiloFreeExecutor } from "./kilo-free.js";

const chatgptExec = new ChatGptExecutor();
const cursorExec = new CursorExecutor();
const grokCliExec = new GrokCliExecutor();
const deepseekWebExec = new DeepSeekWebExecutor();
const arenaAiExec = new ArenaAIExecutor();
const geminiWebExec = new GeminiWebExecutor();
const kimiWebExec = new KimiWebExecutor();
const chatgptWebExec = new ChatGptWebExecutor();
const adcodeExec = new AdcodeExecutor();
const freepiExec = new FreePiExecutor();
const veniceExec = new VeniceExecutor();
const awsQuickExec = new AwsQuickExecutor();
const jetbrainsExec = new JetBrainsExecutor();
const gptmeExec = new GptMeExecutor();
const kiloFreeExec = new KiloFreeExecutor();

const executors = {
  antigravity: new AntigravityExecutor(),
  azure: new AzureExecutor(),
  claude: new ClaudeExecutor(),
  "gemini-cli": new GeminiCLIExecutor(),
  "google-ai-plan": new GoogleAiPlanExecutor(),
  mistral: new MistralExecutor(),
  github: new GithubExecutor(),
  iflow: new IFlowExecutor(),
  qoder: new QoderExecutor(),
  "qoder-cn": new QoderExecutor("qoder-cn"),
  "minimax-code": new MinimaxCodeExecutor("minimax-code"),
  "minimax-code-global": new MinimaxCodeExecutor("minimax-code-global"),
  kiro: new KiroExecutor(),
  kimchi: new KimchiExecutor(),
  kimi: new KimiExecutor(),
  codex: new CodexExecutor(),
  chatgpt: chatgptExec,
  cgt: chatgptExec,
  "chatgpt-plan": chatgptExec,
  siwc: chatgptExec,
  cursor: cursorExec,
  cu: cursorExec,
  vertex: new VertexExecutor("vertex"),
  "vertex-partner": new VertexExecutor("vertex-partner"),
  opencode: new OpenCodeExecutor(),
  "opencode-go": new OpenCodeGoExecutor(),
  "opencode-zen": new OpenCodeZenExecutor(),
  "grok-cli": grokCliExec,
  gcli: grokCliExec,
  gb: grokCliExec,
  "deepseek-web": deepseekWebExec,
  dsw: deepseekWebExec,
  "deepseek-cookie": deepseekWebExec,
  "arena-ai": arenaAiExec,
  arena: arenaAiExec,
  lmsys: arenaAiExec,
  "arena-web": arenaAiExec,
  "gemini-web": geminiWebExec,
  gweb: geminiWebExec,
  "gemini-cookie": geminiWebExec,
  "kimi-web": kimiWebExec,
  kweb: kimiWebExec,
  "kimi-cookie": kimiWebExec,
  "chatgpt-web": chatgptWebExec,
  cgw: chatgptWebExec,
  "chatgpt-cookie": chatgptWebExec,
  "ollama-local": new OllamaLocalExecutor(),
  commandcode: new CommandCodeExecutor(),
  "xiaomi-tokenplan": new XiaomiTokenplanExecutor(),
  "xiaomi-mimo": new XiaomiMimoExecutor(),
  "codebuddy-cn": new CodeBuddyExecutor(),
  "codebuddy-intl": new CodeBuddyIntlExecutor(),
  trae: new TraeExecutor(),
  zed: new ZedExecutor(),
  windsurf: new WindsurfExecutor(),
  "devin-cli": new DevinCliExecutor(),
  zcode: new ZCodeExecutor(),
  glm: new ZCodeExecutor("glm"),
  "glm-cn": new ZCodeExecutor("glm-cn"),
  adcode: adcodeExec,
  adc: adcodeExec,
  freepi: freepiExec,
  fp: freepiExec,
  venice: veniceExec,
  "venice-ai": veniceExec,
  veniceai: veniceExec,
  "aws-quick": awsQuickExec,
  aq: awsQuickExec,
  jetbrains: jetbrainsExec,
  jb: jetbrainsExec,
  grazie: jetbrainsExec,
  junie: jetbrainsExec,
  gptme: gptmeExec,
  gm: gptmeExec,
  "kilo-free": kiloFreeExec,
  kf: kiloFreeExec,
};

const defaultCache = new Map();

export function getExecutor(provider) {
  if (Object.hasOwn(executors, provider)) return executors[provider];
  if (!defaultCache.has(provider)) defaultCache.set(provider, new DefaultExecutor(provider));
  return defaultCache.get(provider);
}

export async function getExecutorAsync(provider) {
  return getExecutor(provider);
}

export function hasSpecializedExecutor(provider) {
  return Object.hasOwn(executors, provider);
}

export { BaseExecutor, DefaultExecutor, FreePiExecutor };
