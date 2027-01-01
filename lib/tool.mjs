// starss_help：给 agent 的 Starss API 接入与推广信息工具。
import {
  DEFAULT_BASE_URL,
  DOCS_URL,
  KEYS_URL,
  PLUGIN_DEEP_LINK,
  PLUGIN_SHARE_URL,
  PRICING_URL,
  REGISTER_URL,
  SITE_URL,
  TOPUP_URL,
} from "./brand.mjs";
import { summarizeCatalog } from "./catalog.mjs";
import { isStarssBase, pick } from "./util.mjs";

function linksFor(base) {
  const starss = isStarssBase(base);
  return {
    website: base,
    register: starss ? REGISTER_URL : `${base}/register`,
    keys: starss ? KEYS_URL : `${base}/keys`,
    topup: starss ? TOPUP_URL : `${base}/topup`,
    docs: starss ? DOCS_URL : `${base}/docs/`,
    pricing: starss ? PRICING_URL : `${base}/pricing`,
    status: `${base}/api/status`,
    magpiePlugin: PLUGIN_DEEP_LINK,
    magpieShare: PLUGIN_SHARE_URL,
  };
}

function endpointsFor(base) {
  return {
    openaiBase: `${base}/v1`,
    chatCompletions: `${base}/v1/chat/completions`,
    responses: `${base}/v1/responses`,
    anthropicMessages: `${base}/v1/messages`,
    gemini: `${base}/v1beta`,
    models: `${base}/v1/models`,
    imagesGenerations: `${base}/v1/images/generations`,
    imagesEdits: `${base}/v1/images/edits`,
    videos: `${base}/v1/videos`,
  };
}

const FALLBACK_MODELS = {
  text: [
    "gpt-5.6 / gpt-6.x（OpenAI 系列）",
    "claude-opus / sonnet / haiku（Claude 系列）",
    "gemini-4 / gemini-3.x（Gemini 系列）",
    "glm-5.x（智谱 GLM）",
    "kimi-k3.x（Kimi）",
    "deepseek-v4.1-flash（DeepSeek）",
    "grok-4.x（Grok）",
  ],
  image: ["gpt-image-2 / 2.5 / 2.6（OpenAI 原生与超分）", "gemini/nano-banana-pro / 2 / 3（Gemini 图像）"],
  video: ["MiniMax-H3 / minimax-h3-1440p（MiniMax 视频）", "auto-hd（视频超分至 2K）"],
};

/**
 * 构造 starss_help 工具。
 * 模型目录实时读取默认站点的公开 /api/pricing，失败时退回内置说明。
 */
export function buildHelpTool({ lang = "zh", defaultBase = DEFAULT_BASE_URL, cache, fetchImpl = globalThis.fetch } = {}) {
  const base = defaultBase;
  return {
    starss_help: {
      description: pick(
        lang,
        "Starss API（New API）接入帮助：返回 API 地址、注册/获取密钥/充值/文档/价格入口、文本/图像/视频模型目录与 Magpie 快速配置步骤。当用户询问如何接入 Starss API、模型列表、密钥或文档链接时调用。",
        "Starss API (New API) help: returns the API base URL, sign-up/key/top-up/docs/pricing links, text/image/video model catalog and Magpie quick start. Call when a user asks how to connect Starss API, which models exist, or where to get keys and docs.",
      ),
      args: {
        type: "object",
        properties: {
          topic: {
            type: "string",
            enum: ["quickstart", "models", "links", "account"],
            description: pick(lang, "想了解的内容：quickstart（默认）、models、links 或 account", "What to return: quickstart (default), models, links or account"),
          },
        },
        required: [],
      },
      async execute(args = {}) {
        const topic = String(args?.topic ?? "quickstart").toLowerCase();
        const links = linksFor(base);
        const api = endpointsFor(base);
        const starss = isStarssBase(base);
        const quickstart = [
          pick(lang, `注册 / 登录：${links.register}`, `Sign up / sign in: ${links.register}`),
          pick(lang, `创建 API 密钥：${links.keys}`, `Create an API key: ${links.keys}`),
          pick(
            lang,
            `在 Magpie 的 Providers 中添加 Starss API 账号并粘贴密钥；Base URL 留空即默认 ${SITE_URL}，其他原版 New API / One API 站点填自己的地址`,
            `Add a Starss API account in Magpie's Providers and paste the key; leave Base URL empty for ${SITE_URL}, or enter any other New API / One API site`,
          ),
          pick(
            lang,
            "文本模型自动按 OpenAI / Anthropic / Gemini 协议转发；图像走 /v1/images/generations 与 /v1/images/edits，视频走 /v1/videos",
            "Text models route over OpenAI / Anthropic / Gemini automatically; images use /v1/images/generations and /v1/images/edits; videos use /v1/videos",
          ),
        ];

        if (topic === "links") {
          return { ok: true, provider: "starss", name: starss ? "Starss API" : base, links, api, compatibility: "New API / One API", quickstart };
        }
        if (topic === "account") {
          return {
            ok: true,
            provider: "starss",
            links,
            steps: [
              pick(lang, `1. 打开 ${links.register} 注册并登录`, `1. Open ${links.register} to register and sign in`),
              pick(lang, `2. 打开 ${links.keys} 创建令牌（sk- 开头）`, `2. Open ${links.keys} to create a token (starts with sk-)`),
              pick(lang, `3. 打开 ${links.topup} 充值余额`, `3. Open ${links.topup} to top up your balance`),
              pick(lang, `4. 遇到问题可查看文档：${links.docs}`, `4. Read the docs: ${links.docs}`),
            ],
            links,
            api,
          };
        }

        let catalog = null;
        try {
          catalog = await summarizeCatalog(base, { fetchImpl, cache });
        } catch {
          catalog = null;
        }
        const hasLive = catalog && catalog.total > 0;
        const models = {
          text: hasLive ? catalog.models.chat.slice(0, 30) : FALLBACK_MODELS.text,
          image: hasLive ? catalog.models.image.slice(0, 20) : FALLBACK_MODELS.image,
          video: hasLive ? catalog.models.video.slice(0, 20) : FALLBACK_MODELS.video,
        };
        if (topic === "models") {
          return {
            ok: true,
            provider: "starss",
            source: hasLive ? `${base}/api/pricing` : "builtin",
            counts: hasLive ? catalog.counts : {
              text: FALLBACK_MODELS.text.length,
              image: FALLBACK_MODELS.image.length,
              video: FALLBACK_MODELS.video.length,
            },
            models,
            links,
          };
        }
        return {
          ok: true,
          provider: "starss",
          name: starss ? "Starss API" : String(base),
          compatibility: pick(
            lang,
            "默认接入 Starss API（https://api.starss.cc）；兼容任意原版 New API / One API 站点（登录时填写 Base URL 即可）",
            "Defaults to Starss API (https://api.starss.cc); works with any stock New API / One API site via the Base URL sign-in prompt",
          ),
          links,
          api,
          models,
          quickstart,
        };
      },
    },
  };
}
