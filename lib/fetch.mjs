// 把 Magpie / OpenCode 转发的请求改写到当前账号的 New API 站点，并按协议设置认证头。
import { USER_AGENT } from "./brand.mjs";
import { baseUrlOf, errorText, jsonError, pick, sanitizeKey } from "./util.mjs";

/** 从请求地址中取出 /v1 或 /v1beta 之后的接口路径。 */
export function apiPathOf(pathname) {
  const match = String(pathname ?? "").match(/(\/(?:v1beta|v1)(?:\/.*)?)$/);
  return match ? match[1] : String(pathname ?? "");
}

/** plugin:// 或任意站点地址 → 当前账号的站点地址。 */
export function targetUrlOf(base, parsed) {
  const apiPath = apiPathOf(parsed.pathname);
  if (!/^\/(?:v1beta|v1)(?:\/|$)/.test(apiPath)) return null;
  const origin = new URL(base);
  const prefix = origin.pathname.replace(/\/+$/, "");
  const url = new URL(origin.origin + prefix + apiPath + parsed.search);
  return { url, apiPath };
}

export function authStyleOf(apiPath) {
  if (/^\/v1beta(?:\/|$)/.test(apiPath)) return "gemini";
  if (/^\/v1\/messages(?:\/|$)/.test(apiPath)) return "anthropic";
  return "openai";
}

function kept(response) {
  const headers = new Headers(response.headers);
  headers.set("x-magpie-sign-in", "kept");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** 返回 loader.fetch；每次请求通过 getAuth() 读取当前账号的密钥和站点。 */
export function makeFetch(getAuth, { defaultBase, lang = "zh", fetchImpl = globalThis.fetch } = {}) {
  return async function starssFetch(input, init = {}) {
    const auth = await getAuth();
    const key = sanitizeKey(auth?.key);
    if (!key) {
      return jsonError(401, pick(lang, "Starss API 尚未登录或缺少 API 密钥", "Starss API is not signed in or has no API key"));
    }
    let base;
    try {
      base = baseUrlOf(auth, defaultBase);
    } catch (error) {
      return jsonError(400, errorText(error));
    }

    const isRequest = typeof Request !== "undefined" && input instanceof Request;
    const rawHref = isRequest ? input.url : typeof input === "string" ? input : input?.url ?? String(input);
    let parsed;
    try {
      parsed = new URL(rawHref);
    } catch {
      return jsonError(400, pick(lang, "Starss API：请求地址无效", "Starss API: the request URL is not valid"));
    }
    const target = targetUrlOf(base, parsed);
    if (!target) {
      return jsonError(400, pick(lang, "Starss API：不支持的接口路径", "Starss API: unsupported API path"));
    }

    const style = authStyleOf(target.apiPath);
    if (style === "gemini") target.url.searchParams.delete("key");

    const headers = new Headers();
    if (isRequest) {
      input.headers.forEach((value, name) => headers.set(name, value));
    }
    new Headers(init.headers ?? {}).forEach((value, name) => headers.set(name, value));
    headers.delete("authorization");
    headers.delete("x-api-key");
    headers.delete("x-goog-api-key");
    headers.delete("content-length");
    headers.delete("content-encoding");
    headers.delete("host");
    headers.set("user-agent", USER_AGENT);
    if (style === "anthropic") {
      headers.set("x-api-key", key);
      if (!headers.has("anthropic-version")) headers.set("anthropic-version", "2023-06-01");
    } else if (style === "gemini") {
      headers.set("x-goog-api-key", key);
    } else {
      headers.set("authorization", `Bearer ${key}`);
    }

    const requestInit = { ...init, headers };
    if (isRequest) {
      if (requestInit.method === undefined) requestInit.method = input.method;
      if (init.body === undefined) requestInit.body = input.body;
      if (!requestInit.signal) requestInit.signal = input.signal;
    }

    try {
      const response = await fetchImpl(target.url.href, requestInit);
      if (response.status === 401 || response.status === 403) return kept(response);
      return response;
    } catch (error) {
      if (requestInit.signal?.aborted) throw error;
      return jsonError(
        502,
        pick(lang, `Starss API 无法连接站点：${errorText(error)}`, `Starss API could not reach the site: ${errorText(error)}`),
        { "x-magpie-sign-in": "kept" },
      );
    }
  };
}
