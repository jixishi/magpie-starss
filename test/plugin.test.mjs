import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import StarssPlugin from "../index.mjs";
import { DEFAULT_BASE_URL } from "../lib/brand.mjs";
import { classifyModel, discoverModels, modelEntry } from "../lib/catalog.mjs";
import { apiPathOf, makeFetch, targetUrlOf } from "../lib/fetch.mjs";
import { createCache, normalizeBaseUrl, sanitizeKey, validateBaseUrlInput } from "../lib/util.mjs";
import { buildUsage, runAction } from "../lib/usage.mjs";

test("normalizeBaseUrl handles Starss, custom paths and /v1 suffixes", () => {
  assert.equal(normalizeBaseUrl(""), DEFAULT_BASE_URL);
  assert.equal(normalizeBaseUrl("   "), DEFAULT_BASE_URL);
  assert.equal(normalizeBaseUrl("https://api.starss.cc/"), "https://api.starss.cc");
  assert.equal(normalizeBaseUrl("https://api.starss.cc/v1"), "https://api.starss.cc");
  assert.equal(normalizeBaseUrl("https://api.starss.cc/v1/"), "https://api.starss.cc");
  assert.equal(normalizeBaseUrl("api.starss.cc"), "https://api.starss.cc");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:3000/api/v1beta"), "http://127.0.0.1:3000/api");
  assert.equal(normalizeBaseUrl("https://example.com/sub/"), "https://example.com/sub");
  assert.throws(() => normalizeBaseUrl("ftp://example.com"));
  assert.throws(() => normalizeBaseUrl("https://user:pass@example.com"));
  assert.throws(() => normalizeBaseUrl("https://example.com/?x=1"));
  assert.equal(validateBaseUrlInput(""), undefined);
  assert.equal(validateBaseUrlInput("https://api.starss.cc"), undefined);
  assert.equal(typeof validateBaseUrlInput("not a url ://"), "string");
});

test("sanitizeKey trims and removes Bearer / quotes", () => {
  assert.equal(sanitizeKey("  sk-abc  "), "sk-abc");
  assert.equal(sanitizeKey("Bearer sk-abc"), "sk-abc");
  assert.equal(sanitizeKey('"sk-abc"'), "sk-abc");
  assert.equal(sanitizeKey("'sk-abc'"), "sk-abc");
});

test("classifyModel uses supported endpoint types and tags", () => {
  const chat = {
    supported_endpoint_types: ["openai", "openai-response", "anthropic", "gemini"],
    tags: "推理,工具,多模态,1M",
    description: "test chat",
  };
  const claude = { supported_endpoint_types: ["anthropic", "openai"], tags: "推理,工具,文件,多模态,200K" };
  const image = { supported_endpoint_types: ["image-generation"], tags: "图像生成,文生图,图生图" };
  const video = { supported_endpoint_types: ["openai-video"], tags: "视频生成,2K" };
  const upscale = { supported_endpoint_types: ["openai-video"], tags: "视频超分,2K" };

  assert.equal(classifyModel("gpt-5.6", chat), "chat");
  assert.equal(classifyModel("claude-opus-4-5", claude), "chat");
  assert.equal(classifyModel("gemini/nano-banana-2", image), "image");
  assert.equal(classifyModel("MiniMax-H3", video), "video");
  assert.equal(classifyModel("auto-hd", upscale), "video");
  assert.equal(classifyModel("dall-e-3", null), "image");
  assert.equal(classifyModel("sora-2", null), "video");
  assert.equal(classifyModel("gemini-2.5-flash-image", null), "image");
  assert.equal(classifyModel("gpt-4o-mini", null), "chat");
  assert.equal(classifyModel("text-embedding-3-large", { supported_endpoint_types: ["embeddings"] }), null);
});

test("modelEntry builds text, image and video entries", () => {
  const base = "https://api.starss.cc";
  const chat = modelEntry({
    model: "claude-opus-4-5",
    kind: "chat",
    base,
    providerId: "starss",
    info: { supported_endpoint_types: ["anthropic", "openai"], tags: "推理,工具,文件,多模态,200K" },
  });
  assert.equal(chat.id, "claude-opus-4-5");
  // 只要同时支持 openai，就优先走最通用的 OpenAI 兼容协议
  assert.equal(chat.api.npm, "@ai-sdk/openai-compatible");
  assert.equal(chat.api.url, base + "/v1");
  assert.equal(chat.limit.context, 200000);
  assert.equal(chat.capabilities.reasoning, true);
  assert.equal(chat.capabilities.attachment, true);
  assert.equal(chat.capabilities.input.image, true);
  assert.equal(chat.capabilities.output.text, true);

  const claudeOnly = modelEntry({
    model: "claude-only",
    kind: "chat",
    base,
    providerId: "starss",
    info: { supported_endpoint_types: ["anthropic"] },
  });
  assert.equal(claudeOnly.api.npm, "@ai-sdk/anthropic");
  assert.equal(claudeOnly.api.url, base + "/v1");

  const geminiOnly = modelEntry({
    model: "gemini-only",
    kind: "chat",
    base,
    providerId: "starss",
    info: { supported_endpoint_types: ["gemini"] },
  });
  assert.equal(geminiOnly.api.npm, "@ai-sdk/google");
  assert.equal(geminiOnly.api.url, base + "/v1beta");

  const image = modelEntry({ model: "gemini/nano-banana-2", kind: "image", base, providerId: "starss", info: null });
  assert.equal(image.api.npm, "@ai-sdk/openai-compatible");
  assert.equal(image.api.url, base + "/v1");
  assert.equal(image.capabilities.output.image, true);
  assert.equal(image.capabilities.output.text, false);
  assert.equal(image.capabilities.input.image, true);
  assert.equal(image.capabilities.toolcall, false);

  const video = modelEntry({ model: "MiniMax-H3", kind: "video", base, providerId: "starss", info: null });
  assert.equal(video.capabilities.output.video, true);
  assert.equal(video.capabilities.output.text, false);
  assert.equal(video.capabilities.input.video, true);
  assert.equal(video.capabilities.toolcall, false);
});

test("apiPathOf / targetUrlOf rewrite plugin:// and arbitrary origins", () => {
  assert.equal(apiPathOf("/v1/chat/completions"), "/v1/chat/completions");
  assert.equal(apiPathOf("/proxy/v1/chat/completions"), "/v1/chat/completions");
  assert.equal(apiPathOf("/v1beta/models/x:generateContent"), "/v1beta/models/x:generateContent");
  assert.equal(apiPathOf("/foo/bar"), "/foo/bar");

  const target = targetUrlOf("https://api.starss.cc", new URL("plugin://starss/v1/images/generations"));
  assert.equal(target.url.href, "https://api.starss.cc/v1/images/generations");

  const custom = targetUrlOf("https://example.org/sub", new URL("https://api.starss.cc/v1/videos?x=1"));
  assert.equal(custom.url.href, "https://example.org/sub/v1/videos?x=1");
  assert.equal(targetUrlOf("https://api.starss.cc", new URL("plugin://starss/api/user/self")), null);
});

test("makeFetch rewrites URLs and protocol auth headers", async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init, headers: new Headers(init.headers) });
    if (url.endsWith("/fail")) {
      return new Response(JSON.stringify({ error: { message: "nope" } }), { status: 401, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const auth = { type: "api", key: "sk-secret", metadata: {} };
  const fetch = makeFetch(async () => auth, { defaultBase: "https://api.starss.cc", fetchImpl: mockFetch });

  await fetch("plugin://starss/v1/chat/completions", { method: "POST", headers: { authorization: "Bearer placeholder", "content-type": "application/json" }, body: "{}" });
  assert.equal(calls[0].url, "https://api.starss.cc/v1/chat/completions");
  assert.equal(calls[0].headers.get("authorization"), "Bearer sk-secret");
  assert.equal(calls[0].headers.get("content-type"), "application/json");
  assert.equal(calls[0].headers.get("content-length"), null);

  await fetch("plugin://starss/v1/messages", { method: "POST", headers: { "x-api-key": "placeholder" }, body: "{}" });
  assert.equal(calls[1].headers.get("x-api-key"), "sk-secret");
  assert.equal(calls[1].headers.get("authorization"), null);
  assert.equal(calls[1].headers.get("anthropic-version"), "2023-06-01");

  await fetch("plugin://starss/v1beta/models/gemini-4-neon:generateContent?key=leaked", { method: "POST", body: "{}" });
  assert.equal(calls[2].url, "https://api.starss.cc/v1beta/models/gemini-4-neon:generateContent");
  assert.equal(calls[2].headers.get("x-goog-api-key"), "sk-secret");
  assert.equal(calls[2].headers.get("authorization"), null);

  const image = await fetch("plugin://starss/v1/images/generations", { method: "POST", body: '{"model":"gemini/nano-banana-2"}' });
  assert.equal(image.status, 200);
  assert.equal(calls[3].url, "https://api.starss.cc/v1/images/generations");
  assert.equal(calls[3].headers.get("authorization"), "Bearer sk-secret");

  const video = await fetch("plugin://starss/v1/videos/vid_1/content");
  assert.equal(video.status, 200);
  assert.equal(calls[4].url, "https://api.starss.cc/v1/videos/vid_1/content");

  const rejected = await fetch("plugin://starss/api/user/self");
  assert.equal(rejected.status, 400);
  assert.equal(calls.length, 5);

  const kept = await fetch("plugin://starss/v1/fail");
  assert.equal(kept.status, 401);
  assert.equal(kept.headers.get("x-magpie-sign-in"), "kept");
});

test("makeFetch uses custom base from auth metadata and rejects invalid base", async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, headers: new Headers(init.headers) });
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  const fetch = makeFetch(async () => ({ type: "api", key: "sk-x", metadata: { baseURL: "https://example.org/prefix/v1" } }), {
    defaultBase: "https://api.starss.cc",
    fetchImpl: mockFetch,
  });
  await fetch("https://api.starss.cc/v1/images/edits", { method: "POST", body: "x" });
  assert.equal(calls[0].url, "https://example.org/prefix/v1/images/edits");
  assert.equal(calls[0].headers.get("authorization"), "Bearer sk-x");

  const bad = makeFetch(async () => ({ type: "api", key: "sk-x", metadata: { baseURL: "ftp://bad" } }), {
    defaultBase: "https://api.starss.cc",
    fetchImpl: mockFetch,
  });
  const res = await bad("plugin://starss/v1/models");
  assert.equal(res.status, 400);
});

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

async function readBody(req) {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body;
}

test("discoverModels works with a full New API and degrades for original New API", async () => {
  const pricing = {
    success: true,
    group_ratio: { default: 1 },
    data: [
      { model_name: "gpt-5.6", supported_endpoint_types: ["openai", "openai-response"], tags: "推理,多模态,1M" },
      { model_name: "gemini/nano-banana-2", supported_endpoint_types: ["image-generation"], tags: "图像生成,文生图" },
      { model_name: "MiniMax-H3", supported_endpoint_types: ["openai-video"], tags: "视频生成" },
      { model_name: "text-embedding-3-large", supported_endpoint_types: ["embeddings"] },
    ],
  };
  const calls = [];
  const { server, base } = await listen(async (req, res) => {
    const url = new URL(req.url, base);
    calls.push({ path: url.pathname, auth: req.headers.authorization || "" });
    if (url.pathname === "/v1/models") {
      if (req.headers.authorization !== "Bearer sk-live") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "invalid key" } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "gpt-5.6" }, { id: "gemini/nano-banana-2" }, { id: "MiniMax-H3" }, { id: "text-embedding-3-large" }] }));
      return;
    }
    if (url.pathname === "/api/pricing") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(pricing));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
  });
  try {
    const cache = createCache();
    const models = await discoverModels({
      base,
      key: "sk-live",
      providerId: "starss",
      cache,
      fetchImpl: globalThis.fetch,
    });
    assert.deepEqual(Object.keys(models).sort(), ["MiniMax-H3", "gemini/nano-banana-2", "gpt-5.6"]);
    assert.equal(models["gpt-5.6"].capabilities.output.text, true);
    assert.equal(models["gemini/nano-banana-2"].capabilities.output.image, true);
    assert.equal(models["MiniMax-H3"].capabilities.output.video, true);

    // 401 marks the sign-in expired for Magpie
    await assert.rejects(
      () => discoverModels({ base, key: "sk-bad", providerId: "starss", cache: createCache(), fetchImpl: globalThis.fetch }),
      (err) => err.status === 401 && err.signIn === "expired",
    );

    // 原版 New API 没有 /api/pricing 时，仍依靠 /v1/models + 名称启发式工作
    const original = await listen(async (req, res) => {
      const url = new URL(req.url, base);
      if (url.pathname === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: "gpt-4o-mini" }, { id: "dall-e-3" }, { id: "sora-2" }] }));
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
    });
    try {
      const out = await discoverModels({
        base: original.base,
        key: "sk-original",
        providerId: "starss",
        cache: createCache(),
        fetchImpl: globalThis.fetch,
      });
      assert.deepEqual(Object.keys(out).sort(), ["dall-e-3", "gpt-4o-mini", "sora-2"]);
      assert.equal(out["gpt-4o-mini"].capabilities.output.text, true);
      assert.equal(out["dall-e-3"].capabilities.output.image, true);
      assert.equal(out["sora-2"].capabilities.output.video, true);
    } finally {
      original.server.close();
    }
  } finally {
    server.close();
  }
});

test("usage reads token quota and falls back to billing; actions open pages", async () => {
  const mode = { token: true };
  const { server, base } = await listen(async (req, res) => {
    const url = new URL(req.url, base);
    if (url.pathname === "/api/status") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ success: true, data: { quota_per_unit: 500000, quota_display_type: "USD", display_in_currency: true, usd_exchange_rate: 1, system_name: "Starss API", docs_link: "https://api.starss.cc/docs/" } }));
      return;
    }
    if (url.pathname === "/api/usage/token/" && mode.token) {
      if (req.headers.authorization !== "Bearer sk-live") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end("{}");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: true, message: "ok", data: { object: "token_usage", name: "my-token", total_granted: 1000000, total_used: 250000, total_available: 750000, unlimited_quota: false, expires_at: 0 } }));
      return;
    }
    if (url.pathname === "/v1/dashboard/billing/subscription") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ hard_limit_usd: 2, soft_limit_usd: 2, system_hard_limit_usd: 2 }));
      return;
    }
    if (url.pathname === "/v1/dashboard/billing/usage") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", total_usage: 50 }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
  });
  try {
    const auth = { type: "api", key: "sk-live", metadata: { baseURL: base } };
    const getAuth = async () => auth;
    const usage = await buildUsage(getAuth, { defaultBase: base, lang: "zh", cache: createCache(), fetchImpl: globalThis.fetch });
    assert.equal(usage.error, undefined);
    assert.equal(usage.plan, "my-token");
    assert.equal(usage.windows.length, 1);
    assert.equal(usage.windows[0].used, 25);
    assert.equal(usage.windows[0].amount, 0.5);
    assert.equal(usage.windows[0].limit, 2);
    assert.equal(usage.windows[0].unit, "$");
    assert.deepEqual(usage.actions.map((a) => a.id), ["register", "keys", "topup", "docs"]);

    // http 站点不会被 Magpie 直接打开，返回提示文案
    const register = await runAction(getAuth, { defaultBase: base, lang: "zh", fetchImpl: globalThis.fetch }, "register");
    assert.match(register.message, /register/);
    // https 站点返回可打开链接（用 mock fetch 避免真实联网）
    const httpsAuth = { type: "api", key: "sk-live", metadata: { baseURL: "https://api.starss.cc" } };
    const mockStatusFetch = async () =>
      new Response(JSON.stringify({ success: true, data: { system_name: "Starss API", docs_link: "https://api.starss.cc/docs/" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const docs = await runAction(async () => httpsAuth, { defaultBase: "https://api.starss.cc", lang: "zh", fetchImpl: mockStatusFetch }, "docs");
    assert.equal(docs.url, "https://api.starss.cc/docs/");
    const regHttps = await runAction(async () => httpsAuth, { defaultBase: "https://api.starss.cc", lang: "zh", fetchImpl: mockStatusFetch }, "register");
    assert.equal(regHttps.url, "https://api.starss.cc/register");

    // 原版 New API / One API 没有 /api/usage/token/ 时走 billing 接口
    mode.token = false;
    const fallback = await buildUsage(getAuth, { defaultBase: base, lang: "zh", cache: createCache(), fetchImpl: globalThis.fetch });
    assert.equal(fallback.error, undefined);
    assert.equal(fallback.windows[0].amount, 0.5);
    assert.equal(fallback.windows[0].limit, 2);
  } finally {
    server.close();
  }
});

test("StarssPlugin exposes provider, auth, config and help tool hooks", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "starss-magpie-"));
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ lang: "zh" }));
  const plugin = await StarssPlugin({ directory: dir }, {});
  assert.equal(typeof plugin.config, "function");
  assert.equal(plugin.auth.provider, "starss");
  assert.equal(plugin.provider.id, "starss");
  assert.equal(plugin.auth.methods[0].type, "api");
  assert.equal(plugin.auth.methods[0].prompts[0].key, "baseURL");
  assert.equal(typeof plugin.auth.loader, "function");
  assert.equal(typeof plugin.auth.usage, "function");
  assert.equal(typeof plugin.auth.action, "function");
  assert.equal(typeof plugin.tool.starss_help.execute, "function");

  const cfg = { provider: {} };
  await plugin.config(cfg);
  assert.equal(cfg.provider.starss.name, "Starss API");
  assert.equal(cfg.provider.starss.api, "https://api.starss.cc/v1");
  assert.equal(cfg.provider.starss.website, "https://api.starss.cc");
  assert.equal(cfg.provider.starss.keysUrl, "https://api.starss.cc/keys");

  // 用户已有自定义配置时不覆盖
  const cfg2 = { provider: { starss: { name: "My Starss", api: "https://custom.example/v1" } } };
  await plugin.config(cfg2);
  assert.equal(cfg2.provider.starss.name, "My Starss");
  assert.equal(cfg2.provider.starss.api, "https://custom.example/v1");

  const help = await plugin.tool.starss_help.execute({ topic: "links" });
  assert.equal(help.ok, true);
  assert.equal(help.links.register, "https://api.starss.cc/register");
  assert.equal(help.api.chatCompletions, "https://api.starss.cc/v1/chat/completions");
  assert.equal(help.api.imagesGenerations, "https://api.starss.cc/v1/images/generations");
  assert.equal(help.api.videos, "https://api.starss.cc/v1/videos");

  const loader = await plugin.auth.loader(async () => ({ type: "api", key: "sk-abc", metadata: {} }));
  assert.equal(loader.apiKey, "sk-abc");
  assert.equal(typeof loader.fetch, "function");

  // 未签到时返回空模型表
  assert.deepEqual(await plugin.provider.models({}, {}), {});
  fs.rmSync(dir, { recursive: true, force: true });
});

test("createCache deduplicates in-flight loads and skips null negative caching", async () => {
  const cache = createCache();
  let calls = 0;
  const loader = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 20));
    return { ok: true, n: calls };
  };
  const results = await Promise.all([
    cache.getOr("shared", 60_000, loader),
    cache.getOr("shared", 60_000, loader),
    cache.getOr("shared", 60_000, loader),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(results, [
    { ok: true, n: 1 },
    { ok: true, n: 1 },
    { ok: true, n: 1 },
  ]);

  let nullCalls = 0;
  const first = await cache.getOr(
    "nullable",
    60_000,
    async () => {
      nullCalls += 1;
      return nullCalls === 1 ? null : { recovered: true };
    },
    { shouldCache: (v) => v !== null },
  );
  assert.equal(first, null);
  const second = await cache.getOr(
    "nullable",
    60_000,
    async () => {
      nullCalls += 1;
      return { recovered: true };
    },
    { shouldCache: (v) => v !== null },
  );
  assert.deepEqual(second, { recovered: true });
  assert.equal(nullCalls, 2);
});

test("discoverModels retries transient 502, deduplicates /api/pricing across keys, and recovers after pricing failure", async () => {
  let pricingCalls = 0;
  let pricingFailOnce = true;
  let imgKeyCalls = 0;
  let groupSwitched = false;
  const { server, base } = await listen(async (req, res) => {
    const url = new URL(req.url, base);
    if (url.pathname === "/api/pricing") {
      pricingCalls += 1;
      if (pricingFailOnce) {
        pricingFailOnce = false;
        res.writeHead(502, { "content-type": "application/json" });
        res.end("{}");
        return;
      }
      await new Promise((r) => setTimeout(r, 20));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          success: true,
          data: [
            { model_name: "gpt-6.3-astra", supported_endpoint_types: ["openai"], tags: "推理,多模态" },
            { model_name: "custom-canvas-v1", supported_endpoint_types: ["image-generation"], tags: "图像生成" },
            { model_name: "gemini/nano-banana-3", supported_endpoint_types: ["image-generation"], tags: "图像生成" },
          ],
        }),
      );
      return;
    }
    if (url.pathname === "/v1/models") {
      if (req.headers.authorization === "Bearer sk-img") {
        imgKeyCalls += 1;
        if (imgKeyCalls === 1) {
          res.writeHead(502, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "bad gateway" } }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: "custom-canvas-v1" }, { id: "gemini/nano-banana-3" }] }));
        return;
      }
      if (req.headers.authorization === "Bearer sk-switch") {
        const list = groupSwitched
          ? [{ id: "gpt-6.3-astra" }, { id: "gemini/nano-banana-3" }]
          : [{ id: "gpt-6.3-astra" }];
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: list }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "gpt-6.3-astra" }] }));
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });

  try {
    const cache = createCache();
    // 1. 首次 /api/pricing 502 失败不会被负缓存 5 分钟
    const firstPass = await discoverModels({
      base,
      key: "sk-switch",
      providerId: "starss",
      cache,
      fetchImpl: globalThis.fetch,
      modelsTtlMs: 30,
      retryDelayMs: 10,
    });
    assert.deepEqual(Object.keys(firstPass), ["gpt-6.3-astra"]);
    assert.equal(pricingCalls, 1);

    // 2. 多 Key 并发刷新：/api/pricing 自动恢复且并发去重只请求 1 次，sk-img 遇到 502 自动重试成功拿到图像模型
    const [chatModels, imgModels] = await Promise.all([
      discoverModels({ base, key: "sk-chat", providerId: "starss", cache, fetchImpl: globalThis.fetch, retryDelayMs: 10 }),
      discoverModels({ base, key: "sk-img", providerId: "starss", cache, fetchImpl: globalThis.fetch, retryDelayMs: 10 }),
    ]);
    assert.equal(pricingCalls, 2);
    assert.equal(imgKeyCalls, 2);
    assert.equal(chatModels["gpt-6.3-astra"].capabilities.output.text, true);
    assert.equal(imgModels["custom-canvas-v1"].capabilities.output.image, true);
    assert.equal(imgModels["custom-canvas-v1"].capabilities.output.text, false);
    assert.equal(imgModels["gemini/nano-banana-3"].capabilities.output.image, true);

    // 3. 令牌在控制台切到 auto 后，短 TTL 过期即可立即拿到新分组的生图模型（无需等 60s）
    groupSwitched = true;
    await new Promise((r) => setTimeout(r, 40));
    const afterSwitch = await discoverModels({
      base,
      key: "sk-switch",
      providerId: "starss",
      cache,
      fetchImpl: globalThis.fetch,
      modelsTtlMs: 30,
      retryDelayMs: 10,
    });
    assert.deepEqual(Object.keys(afterSwitch).sort(), ["gemini/nano-banana-3", "gpt-6.3-astra"]);
    assert.equal(afterSwitch["gemini/nano-banana-3"].capabilities.output.image, true);

    // 4. 新图像模型名称启发式（无 /api/pricing 场景）
    assert.equal(classifyModel("qwen-image-2.0", null), "image");
    assert.equal(classifyModel("jimeng-4.0", null), "image");
    assert.equal(classifyModel("hunyuan-image-alpha", null), "image");
  } finally {
    server.close();
  }
});
