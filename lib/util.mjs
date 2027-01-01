// 通用工具：站点地址规范化、密钥清洗、超时请求、语言与缓存。
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_BASE_URL, USER_AGENT } from "./brand.mjs";

/** 去掉用户粘贴时的 Bearer 前缀、引号与首尾空白。 */
export function sanitizeKey(value) {
  let key = String(value ?? "").trim();
  if (/^bearer\s+/i.test(key)) key = key.replace(/^bearer\s+/i, "").trim();
  if (key.length >= 2) {
    const first = key[0];
    const last = key[key.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      key = key.slice(1, -1).trim();
    }
  }
  return key.slice(0, 4096);
}

/** New API 站点可带子路径；去掉末尾斜杠和常见的 /v1、/v1beta 后缀。 */
export function normalizeBaseUrl(value, fallback = DEFAULT_BASE_URL) {
  let raw = String(value ?? "").trim();
  if (!raw) return fallback;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("请输入有效的站点地址，例如 https://api.starss.cc");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("站点地址必须以 http:// 或 https:// 开头");
  }
  if (url.username || url.password) throw new Error("站点地址不能包含用户名或密码");
  if (url.search || url.hash) throw new Error("站点地址不能包含查询参数或片段");
  let pathname = url.pathname.replace(/\/+$/, "");
  pathname = pathname.replace(/\/v1beta$/i, "").replace(/\/v1$/i, "");
  if (pathname === "/") pathname = "";
  return `${url.origin}${pathname}`;
}

/** Magpie 的 validate 约定：合法返回 undefined，不合法返回错误文案。 */
export function validateBaseUrlInput(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return undefined;
  try {
    normalizeBaseUrl(raw);
    return undefined;
  } catch (error) {
    return error?.message || "请输入有效的站点地址";
  }
}

/** 每个账号的站点：登录时填写的 baseURL 优先，否则用插件默认站点。 */
export function baseUrlOf(auth, fallback = DEFAULT_BASE_URL) {
  const md = auth?.metadata ?? {};
  const raw = md.baseURL ?? md.baseUrl ?? md.base_url ?? "";
  return normalizeBaseUrl(raw, fallback);
}

/** 是否 Starss 官方站点（用于决定推广链接的文案与文档入口）。 */
export function isStarssBase(base) {
  try {
    return /(^|\.)starss\.cc$/i.test(new URL(base).hostname);
  } catch {
    return false;
  }
}

/** 读取 Magpie 的界面语言；仅需中英两档。 */
export function languageOf(input) {
  const directory = typeof input?.directory === "string" ? input.directory : "";
  try {
    if (directory) {
      const settings = JSON.parse(fs.readFileSync(path.join(directory, "settings.json"), "utf8"));
      const lang = String(settings?.lang ?? "").trim().toLowerCase();
      if (lang && lang !== "system") return lang.startsWith("zh") ? "zh" : "en";
    }
  } catch {
    // 没有 settings.json 时按环境语言判断。
  }
  let locale = "";
  try {
    locale = String(Intl.DateTimeFormat().resolvedOptions().locale || "");
  } catch {
    locale = "";
  }
  const env = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || process.env.LANGUAGE || locale;
  return /^zh/i.test(String(env)) ? "zh" : "en";
}

export function pick(lang, zh, en) {
  return lang === "zh" ? zh : en;
}

/** 把中文/英文错误整理成一行可读文案。 */
export function errorText(error) {
  const message = String(error?.message ?? error ?? "").trim();
  return message || "unknown error";
}

/** 带超时、可响应外部取消的信号。 */
export function linkedAbort(signal, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup() {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
    },
  };
}

/** GET JSON；返回状态码与解析后的 JSON（解析失败为 null）。 */
export async function requestJson(url, { headers = {}, signal, timeoutMs = 20_000, fetchImpl = globalThis.fetch } = {}) {
  const link = linkedAbort(signal, timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { accept: "application/json", "user-agent": USER_AGENT, ...headers },
      signal: link.signal,
      redirect: "follow",
    });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: response.status, ok: response.ok, json, text, headers: response.headers };
  } catch (error) {
    if (link.timedOut()) {
      const timeout = new Error(`请求超时（${timeoutMs} ms）`);
      timeout.code = "timeout";
      throw timeout;
    }
    throw error;
  } finally {
    link.cleanup();
  }
}

/** 读取上游错误信息。 */
export function upstreamError(data, status) {
  const message =
    data?.error?.message ||
    data?.message ||
    data?.msg ||
    (typeof data?.error === "string" ? data.error : "") ||
    "";
  return String(message).trim() || `HTTP ${status}`;
}

/** 可响应外部 AbortSignal 的延时。 */
export function sleep(ms, signal) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("aborted"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error("aborted"));
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** 带并发去重（in-flight dedupe）与可选过滤的 TTL 缓存；force 时跳过已有缓存与进行中任务。 */
export function createCache() {
  const store = new Map();
  const inflight = new Map();
  return {
    async getOr(key, ttlMs, loader, { force = false, shouldCache } = {}) {
      const now = Date.now();
      if (!force) {
        const hit = store.get(key);
        if (hit && hit.expires > now) return hit.value;
        const pending = inflight.get(key);
        if (pending) return pending;
      }
      const run = Promise.resolve()
        .then(() => loader())
        .then((value) => {
          const okToCache = ttlMs > 0 && (typeof shouldCache === "function" ? shouldCache(value) : true);
          if (okToCache) {
            store.set(key, { value, expires: Date.now() + ttlMs });
          } else if (force) {
            store.delete(key);
          }
          return value;
        })
        .finally(() => {
          if (inflight.get(key) === run) inflight.delete(key);
        });
      if (!force) inflight.set(key, run);
      return run;
    },
    delete(key) {
      store.delete(key);
      inflight.delete(key);
    },
    clear() {
      store.clear();
      inflight.clear();
    },
  };
}

/** OpenAI 风格 JSON 错误响应。 */
export function jsonError(status, message, extraHeaders = {}) {
  return new Response(JSON.stringify({ error: { message, type: "starss_plugin" } }), {
    status,
    headers: { "content-type": "application/json", ...extraHeaders },
  });
}
