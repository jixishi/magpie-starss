// 读取 New API 站点目录：模型列表、公开定价与模型能力识别。
import { createHash } from "node:crypto";
import { USER_AGENT } from "./brand.mjs";
import { errorText, pick, requestJson } from "./util.mjs";

const CHAT_ENDPOINTS = new Set([
  "openai",
  "openai-response",
  "openai-response-compact",
  "openai-alpha-search",
  "anthropic",
  "gemini",
]);

const IMAGE_TAG_RE = /图像生成|文生图|图生图|图片生成|绘画|image[-_ ]?gen/i;
const VIDEO_TAG_RE = /视频生成|视频超分|文生视频|图生视频|video[-_ ]?gen/i;
const IMAGE_NAME_RE = /(gpt-image|dall[-_ ]?e|nano[-_ ]?banana|imagen|flux|seedream|seededit|stable[-_ ]?diffusion|sdxl|midjourney|kolors|recraft|ideogram|wanx|z-image|(?:^|[\/_.-])image(?:[\/_.-]|$)|generate[-_ ]?image)/i;
const VIDEO_NAME_RE = /(sora|veo(?:[-_.0-9]|$)|kling|hailuo|minimax[-_ ]?h3|vidu|runway|pixverse|(?:^|[\/_.-])h3(?:[\/_.-]|$)|t2v|i2v|text[-_ ]?to[-_ ]?video|image[-_ ]?to[-_ ]?video|video[-_ ]?gen|video[-_ ]?upscal|auto[-_ ]?hd)/i;

const EMPTY_COST = { input: 0, output: 0, cache: { read: 0, write: 0 } };
const IMAGE_NPM = "@ai-sdk/openai-compatible";
// 与 Magpie 官方媒体插件保持一致：纯视频模型只需 capabilities.output.video。
const VIDEO_NPM = "@ai-sdk/anthropic";

const PROTOCOL = {
  openai: { npm: "@ai-sdk/openai-compatible", basePath: "/v1" },
  responses: { npm: "@ai-sdk/openai", basePath: "/v1" },
  anthropic: { npm: "@ai-sdk/anthropic", basePath: "/v1" },
  gemini: { npm: "@ai-sdk/google", basePath: "/v1beta" },
};

function normalizeEndpoints(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    const value =
      typeof item === "string"
        ? item
        : item && typeof item === "object"
          ? item.name ?? item.type ?? item.id ?? item.endpoint_type ?? ""
          : "";
    const text = String(value).trim().toLowerCase();
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

function endpointName(name) {
  const row = String(name ?? "").trim();
  return row || "";
}

/** 从 /api/pricing 建立一个按模型名（小写）索引的映射。 */
export async function fetchPricing(base, { signal, fetchImpl, timeoutMs = 15_000 } = {}) {
  const response = await requestJson(`${base}/api/pricing`, { signal, fetchImpl, timeoutMs });
  if (!response.ok) return null;
  const rows = Array.isArray(response.json?.data)
    ? response.json.data
    : Array.isArray(response.json)
      ? response.json
      : null;
  if (!rows) return null;
  const map = new Map();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const name = endpointName(row.model_name ?? row.modelName ?? row.id ?? row.name);
    if (!name) continue;
    map.set(name.toLowerCase(), row);
  }
  return { map, rows, groupRatio: response.json?.group_ratio ?? {}, raw: response.json };
}

/** 站点公开配置；失败返回 null。 */
export async function fetchStatus(base, { signal, fetchImpl, timeoutMs = 10_000 } = {}) {
  try {
    const response = await requestJson(`${base}/api/status`, { signal, fetchImpl, timeoutMs });
    if (!response.ok) return null;
    const data = response.json?.data ?? response.json;
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

/** 用 API Key 读取当前分组可用的模型列表。 */
export async function fetchModelsForKey(base, key, { signal, fetchImpl, timeoutMs = 20_000, lang = "zh" } = {}) {
  let response;
  try {
    response = await requestJson(`${base}/v1/models`, {
      signal,
      fetchImpl,
      timeoutMs,
      headers: { authorization: `Bearer ${key}`, "user-agent": USER_AGENT },
    });
  } catch (error) {
    const err = new Error(
      pick(lang, `无法连接站点 ${base}：${errorText(error)}`, `could not reach ${base}: ${errorText(error)}`),
    );
    err.cause = error;
    throw err;
  }
  if (!response.ok) {
    const detail =
      response.json?.error?.message ||
      response.json?.message ||
      response.json?.msg ||
      (typeof response.json?.error === "string" ? response.json.error : "") ||
      `HTTP ${response.status}`;
    const err = new Error(
      pick(
        lang,
        `站点拒绝读取模型列表（HTTP ${response.status}）：${String(detail).trim()}`,
        `the site refused the model list (HTTP ${response.status}): ${String(detail).trim()}`,
      ),
    );
    err.status = response.status;
    if (response.status === 401 || response.status === 403) err.signIn = "expired";
    throw err;
  }
  const payload = response.json;
  const rows = Array.isArray(payload?.data)
    ? payload.data
    : Array.isArray(payload?.models)
      ? payload.models
      : Array.isArray(payload)
        ? payload
        : [];
  const ids = [];
  for (const row of rows) {
    const id =
      typeof row === "string"
        ? row
        : row && typeof row === "object"
          ? row.id ?? row.model ?? row.name ?? ""
          : "";
    const text = String(id).trim();
    if (text && !ids.includes(text)) ids.push(text);
  }
  return ids;
}

function findPricingInfo(map, model) {
  if (!map) return null;
  const lower = String(model).toLowerCase();
  let hit = map.get(lower);
  if (hit) return hit;
  const tail = lower.includes("/") ? lower.slice(lower.lastIndexOf("/") + 1) : "";
  if (tail) {
    hit = map.get(tail);
    if (hit) return hit;
    for (const [key, row] of map) {
      if (key.endsWith("/" + tail)) return row;
    }
  }
  for (const [key, row] of map) {
    const keyTail = key.includes("/") ? key.slice(key.lastIndexOf("/") + 1) : "";
    if (keyTail && keyTail === lower) return row;
  }
  return null;
}

function endpointsOf(info) {
  return normalizeEndpoints(
    info?.supported_endpoint_types ?? info?.supported_endpoints ?? info?.endpoints ?? info?.endpoint_types,
  );
}

/** 返回 "chat" | "image" | "video"；嵌入/重排等非对话模型返回 null。 */
export function classifyModel(model, info) {
  const name = String(model ?? "");
  const tags = String(info?.tags ?? "");
  const eps = endpointsOf(info);
  const hasVideo = eps.some((e) => e.includes("video"));
  const hasImage = eps.some((e) => e.includes("image"));
  if (hasVideo || VIDEO_TAG_RE.test(tags)) return "video";
  if (hasImage || IMAGE_TAG_RE.test(tags)) return "image";
  if (eps.length > 0) {
    if (eps.some((e) => CHAT_ENDPOINTS.has(e) || /^(openai|anthropic|gemini)/.test(e))) return "chat";
    if (eps.some((e) => e.includes("embedding") || e.includes("rerank"))) return null;
  }
  if (IMAGE_NAME_RE.test(name)) return "image";
  if (VIDEO_NAME_RE.test(name)) return "video";
  return "chat";
}

function chooseProtocol(info) {
  const eps = new Set(endpointsOf(info));
  if (eps.size === 0 || eps.has("openai")) return PROTOCOL.openai;
  if (eps.has("openai-response") || eps.has("openai-response-compact")) return PROTOCOL.responses;
  if (eps.has("anthropic")) return PROTOCOL.anthropic;
  if (eps.has("gemini")) return PROTOCOL.gemini;
  return PROTOCOL.openai;
}

function contextLimit(info) {
  for (const source of [info?.tags, info?.description]) {
    if (!source) continue;
    const match = String(source).match(/(\d+(?:\.\d+)?)\s*([KkMm])(?:[-\s]?tokens?)?/);
    if (!match) continue;
    const value = Number(match[1]);
    if (!Number.isFinite(value) || value <= 0) continue;
    return Math.round(value * (match[2].toLowerCase() === "m" ? 1_000_000 : 1000));
  }
  return 0;
}

function formatContext(limit) {
  if (!limit || limit < 1000) return "";
  if (limit >= 1_000_000) {
    const m = limit / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return `${Math.round(limit / 1000)}K`;
}

function isMultimodal(model, info) {
  const text = `${info?.tags ?? ""} ${info?.description ?? ""}`;
  if (/多模态|视觉|文件|图像|图片|音频|vision|multimodal/i.test(text)) return true;
  return /(gpt-4o|gpt-4\.1|gpt-5|gpt-6|claude|gemini|grok-4)/i.test(model);
}

function isReasoning(model, info) {
  const tags = String(info?.tags ?? "");
  if (/推理|reasoning|thinking/i.test(tags)) return true;
  return /(^|[\/_.-])(o[134](?:\.|[-/]|$)|gpt-[56]|claude|gemini-(?:3|4)|grok-4|glm-5|deepseek-(?:r1|v4)|kimi-k3)/i.test(model);
}

/** 构造 Magpie provider.models 所需的运行时模型条目。 */
export function modelEntry({ model, kind = "chat", base, info, providerId }) {
  if (kind === "image") {
    return {
      id: model,
      providerID: providerId,
      name: model,
      api: { id: model, url: `${base}/v1`, npm: IMAGE_NPM },
      status: "active",
      headers: {},
      options: {},
      cost: { ...EMPTY_COST, cache: { ...EMPTY_COST.cache } },
      limit: { context: 0, output: 0 },
      capabilities: {
        temperature: false,
        reasoning: false,
        attachment: true,
        toolcall: false,
        input: { text: true, image: true, audio: false, video: false, pdf: false },
        output: { text: false, image: true, audio: false, video: false, pdf: false },
        interleaved: false,
      },
      release_date: "",
      variants: {},
      tag: "图像",
    };
  }
  if (kind === "video") {
    return {
      id: model,
      providerID: providerId,
      name: model,
      api: { id: model, url: `${base}/v1`, npm: VIDEO_NPM },
      status: "active",
      headers: {},
      options: {},
      cost: { ...EMPTY_COST, cache: { ...EMPTY_COST.cache } },
      limit: { context: 0, output: 0 },
      capabilities: {
        temperature: false,
        reasoning: false,
        attachment: true,
        toolcall: false,
        input: { text: true, image: true, audio: false, video: true, pdf: false },
        output: { text: false, image: false, audio: false, video: true, pdf: false },
        interleaved: false,
      },
      release_date: "",
      variants: {},
      tag: "视频",
    };
  }
  const protocol = chooseProtocol(info);
  const context = contextLimit(info);
  const multimodal = isMultimodal(model, info);
  const entry = {
    id: model,
    providerID: providerId,
    name: model,
    api: { id: model, url: `${base}${protocol.basePath}`, npm: protocol.npm },
    status: "active",
    headers: {},
    options: {},
    cost: { ...EMPTY_COST, cache: { ...EMPTY_COST.cache } },
    limit: { context, output: 0 },
    capabilities: {
      temperature: true,
      reasoning: isReasoning(model, info),
      attachment: multimodal,
      toolcall: true,
      input: { text: true, image: multimodal, audio: false, video: false, pdf: multimodal },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: "",
    variants: {},
  };
  const tag = formatContext(context);
  if (tag) entry.tag = tag;
  return entry;
}

function cacheKeyOf(base, key) {
  const digest = createHash("sha256").update(String(key)).digest("hex").slice(0, 20);
  return `${base}#${digest}`;
}

async function readPricingCached(base, { signal, fetchImpl, cache, force = false } = {}) {
  try {
    return await cache.getOr(
      `pricing:${base}`,
      300_000,
      async () => {
        try {
          return await fetchPricing(base, { signal, fetchImpl });
        } catch {
          return null;
        }
      },
      { force },
    );
  } catch {
    return null;
  }
}

/** 发现当前密钥可用的模型并生成 Magpie 条目。 */
export async function discoverModels({
  base,
  key,
  providerId,
  lang = "zh",
  signal,
  refresh = false,
  cache,
  fetchImpl = globalThis.fetch,
}) {
  if (!key) return {};
  const [ids, pricing] = await Promise.all([
    cache
      ? cache.getOr(
          `models:${cacheKeyOf(base, key)}`,
          60_000,
          () => fetchModelsForKey(base, key, { signal, fetchImpl, lang }),
          { force: refresh },
        )
      : fetchModelsForKey(base, key, { signal, fetchImpl, lang }),
    readPricingCached(base, { signal, fetchImpl, cache, force: refresh }),
  ]);
  const out = {};
  for (const model of ids) {
    const info = findPricingInfo(pricing?.map, model);
    const kind = classifyModel(model, info);
    if (!kind) continue;
    out[model] = modelEntry({ model, kind, base, info, providerId });
  }
  if (ids.length > 0 && Object.keys(out).length === 0) {
    console.warn(`starss: /v1/models returned ${ids.length} models, but none are chat/image/video models`);
  }
  return out;
}

/** 供 starss_help 工具使用：汇总公开价格页里的模型类型。 */
export async function summarizeCatalog(base, { signal, fetchImpl = globalThis.fetch, cache } = {}) {
  const pricing = cache
    ? await readPricingCached(base, { signal, fetchImpl, cache })
    : await fetchPricing(base, { signal, fetchImpl }).catch(() => null);
  const rows = pricing?.rows ?? [];
  const groups = { chat: [], image: [], video: [] };
  for (const row of rows) {
    const name = endpointName(row?.model_name ?? row?.modelName ?? row?.id ?? row?.name);
    if (!name) continue;
    const kind = classifyModel(name, row);
    if (kind && groups[kind] && !groups[kind].includes(name)) groups[kind].push(name);
  }
  return {
    total: rows.length,
    counts: { text: groups.chat.length, image: groups.image.length, video: groups.video.length },
    models: groups,
  };
}
