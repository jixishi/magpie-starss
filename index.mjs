// magpie-starss：Starss API / New API 的 Magpie / OpenCode 供应商插件。
//
// 入口只导出一个插件函数；辅助实现放在 lib/ 中，避免被 Magpie 当成多个插件调用。
import {
  DEFAULT_BASE_URL,
  PROVIDER_ID,
  PROVIDER_NAME,
} from "./lib/brand.mjs";
import { discoverModels } from "./lib/catalog.mjs";
import { makeFetch } from "./lib/fetch.mjs";
import { buildHelpTool } from "./lib/tool.mjs";
import { buildUsage, runAction } from "./lib/usage.mjs";
import {
  createCache,
  errorText,
  languageOf,
  normalizeBaseUrl,
  pick,
  sanitizeKey,
  validateBaseUrlInput,
} from "./lib/util.mjs";

/** 读取插件级默认站点（magpie plugin options 的 baseUrl），无效时回退官方站。 */
function defaultBaseOf(options) {
  const raw = typeof options?.baseUrl === "string" ? options.baseUrl.trim() : "";
  if (!raw) return DEFAULT_BASE_URL;
  try {
    return normalizeBaseUrl(raw, DEFAULT_BASE_URL);
  } catch {
    return DEFAULT_BASE_URL;
  }
}

export default async function StarssPlugin(input = {}, options = {}) {
  const lang = languageOf(input);
  const defaultBase = defaultBaseOf(options);
  const cache = createCache();
  const fetchImpl = globalThis.fetch;

  const signInMethods = [
    {
      type: "api",
      label: pick(lang, "Starss API 密钥", "Starss API key"),
      labels: {
        zh: "Starss API 密钥",
        "zh-TW": "Starss API 金鑰",
        en: "Starss API key",
        ja: "Starss API キー",
        de: "Starss API-Schlüssel",
      },
      placeholder: "sk-...",
      prompts: [
        {
          type: "text",
          key: "baseURL",
          message: pick(
            lang,
            "New API 站点地址（Starss 直接留空；其他原版 New API 站点填自己的地址）",
            "New API base URL (leave empty for Starss; enter your own New API site if different)",
          ),
          messages: {
            zh: "New API 站点地址（留空默认 https://api.starss.cc；其他原版 New API / One API 站点填自己的地址）",
            "zh-TW": "New API 站點位址（留空預設 https://api.starss.cc；其他原版 New API / One API 站點填自己的位址）",
            en: "New API base URL (leave empty for https://api.starss.cc; enter your own New API / One API site if different)",
            ja: "New API のベース URL（空欄なら https://api.starss.cc。他の New API / One API サイトはその URL）",
            de: "New-API-Basis-URL (leer lassen für https://api.starss.cc; eigene New-API-/One-API-Seite eintragen)",
          },
          placeholder: defaultBase,
          validate: validateBaseUrlInput,
        },
      ],
    },
  ];

  return {
    // 告诉 Magpie / OpenCode 提供商的名称、默认地址与推广入口。
    config: async (cfg) => {
      cfg.provider ??= {};
      const was = cfg.provider[PROVIDER_ID] ?? {};
      cfg.provider[PROVIDER_ID] = {
        name: PROVIDER_NAME,
        npm: "@ai-sdk/openai-compatible",
        api: `${defaultBase}/v1`,
        website: defaultBase,
        keysUrl: `${defaultBase}/keys`,
        ...was,
      };
    },

    auth: {
      provider: PROVIDER_ID,
      methods: signInMethods,
      icon: undefined,
      keysUrl: `${defaultBase}/keys`,
      maxConcurrency: 8,

      // 每个账号的 loader：返回真实密钥，并把所有推理请求交给改写站点的 fetch。
      loader: async (getAuth) => {
        const auth = await getAuth();
        const key = sanitizeKey(auth?.key);
        return {
          apiKey: key || "magpie-starss",
          headers: {},
          fetch: makeFetch(getAuth, { defaultBase, lang, fetchImpl }),
        };
      },

      // 卡片额度与快捷入口：注册、密钥、充值、文档。
      usage: async (getAuth) => buildUsage(getAuth, { defaultBase, lang, cache, fetchImpl }),

      // 卡片按钮：打开对应 https 页面（非 https 时返回提示文案）。
      action: async (getAuth, _provider, request = {}) => {
        try {
          return await runAction(getAuth, { defaultBase, lang, fetchImpl }, request?.id);
        } catch (error) {
          return { message: errorText(error) };
        }
      },
    },

    provider: {
      id: PROVIDER_ID,
      // 动态读取当前密钥可见的模型，自动区分文本、图像生成与视频生成模型。
      models: async (provider, { auth, signal, refresh } = {}) => {
        const key = sanitizeKey(auth?.key);
        if (!key) return {};
        let base;
        try {
          base = normalizeBaseUrl(
            auth?.metadata?.baseURL ?? auth?.metadata?.baseUrl ?? auth?.metadata?.base_url ?? "",
            defaultBase,
          );
        } catch (error) {
          throw new Error(errorText(error));
        }
        const built = await discoverModels({
          base,
          key,
          providerId: PROVIDER_ID,
          lang,
          signal,
          refresh: refresh === true,
          cache,
          fetchImpl,
        });
        // 保留用户在配置里手动添加的自定义模型，动态目录覆盖同名条目。
        const configured = {};
        for (const [id, model] of Object.entries(provider?.models ?? {})) {
          configured[id] = model;
        }
        return { ...configured, ...built };
      },
    },

    // 给 agent 的接入/推广帮助工具。
    tool: buildHelpTool({ lang, defaultBase, cache, fetchImpl }),
  };
}
