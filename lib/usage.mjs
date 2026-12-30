// 令牌额度读取与提供商卡片快捷入口（注册、密钥、充值、文档）。
import { DOCS_URL, REGISTER_URL, KEYS_URL, TOPUP_URL } from "./brand.mjs";
import { fetchStatus } from "./catalog.mjs";
import { baseUrlOf, errorText, isStarssBase, pick, requestJson, sanitizeKey } from "./util.mjs";

function quotaInfo(status, lang) {
  const perUnit = Number(status?.quota_per_unit) > 0 ? Number(status.quota_per_unit) : 500000;
  const displayType = String(status?.quota_display_type ?? "USD").toUpperCase();
  const currency = status?.display_in_currency !== false && displayType !== "TOKENS";
  const symbol =
    displayType === "CNY"
      ? "¥"
      : displayType === "CUSTOM"
        ? String(status?.custom_currency_symbol ?? "").trim() || "¤"
        : "$";
  const usdRate = Number(status?.usd_exchange_rate ?? status?.price) > 0 ? Number(status.usd_exchange_rate ?? status.price) : 1;
  const customRate = Number(status?.custom_currency_exchange_rate) > 0 ? Number(status.custom_currency_exchange_rate) : 1;
  const rate = displayType === "CNY" ? usdRate : displayType === "CUSTOM" ? customRate : 1;
  return { perUnit, currency, symbol, rate, displayType, lang };
}

function amountOf(quota, info) {
  const value = Number(quota) || 0;
  if (!info.currency) return value;
  return Number(((value / info.perUnit) * (info.rate || 1)).toFixed(6));
}

function formatAmount(value, info) {
  const n = Number(value) || 0;
  if (!info.currency) return `${Math.round(n)} ${pick(info.lang, "额度", "quota")}`;
  const digits = Math.abs(n) >= 1 ? 2 : 4;
  return `${info.symbol}${n.toFixed(digits)}`;
}

function normalizeDocsUrl(raw) {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch {
    // 忽略无效地址
  }
  return "";
}

function actionUrls(base, status) {
  const docs = normalizeDocsUrl(status?.docs_link) || (isStarssBase(base) ? DOCS_URL : `${base}/docs/`);
  return {
    register: `${base}/register`,
    keys: `${base}/keys`,
    topup: `${base}/topup`,
    docs,
  };
}

function actionsFor(base, status, lang) {
  const brand = isStarssBase(base) ? "Starss API" : String(status?.system_name ?? "").trim() || "";
  return [
    {
      id: "register",
      label: pick(lang, brand ? `注册 ${brand}` : "注册账号", brand ? `Register ${brand}` : "Create account"),
      labels: { zh: brand ? `注册 ${brand}` : "注册账号", en: brand ? `Register ${brand}` : "Create account" },
    },
    {
      id: "keys",
      label: pick(lang, "获取 API 密钥", "Get API key"),
      labels: { zh: "获取 API 密钥", en: "Get API key" },
    },
    {
      id: "topup",
      label: pick(lang, "余额充值", "Top up balance"),
      labels: { zh: "余额充值", en: "Top up balance" },
    },
    {
      id: "docs",
      label: pick(lang, "接入文档", "Documentation"),
      labels: { zh: "接入文档", en: "Documentation" },
    },
  ];
}

function tokenUsageFrom(json) {
  const data = json?.data ?? json;
  if (!data || typeof data !== "object") return null;
  if (!("total_available" in data) && !("total_granted" in data) && !("total_used" in data)) return null;
  return data;
}

async function readTokenUsage(base, key, { fetchImpl, timeoutMs = 10_000 } = {}) {
  for (const suffix of ["/api/usage/token/", "/api/usage/token"]) {
    try {
      const response = await requestJson(`${base}${suffix}`, {
        headers: { authorization: `Bearer ${key}` },
        fetchImpl,
        timeoutMs,
      });
      if (!response.ok) continue;
      const data = tokenUsageFrom(response.json);
      if (data) return data;
    } catch {
      // 某些原版 New API 没有该接口，继续尝试 OpenAI 兼容的账单接口。
    }
  }
  return null;
}

async function readBilling(base, key, { fetchImpl, lang = "zh", timeoutMs = 10_000 } = {}) {
  const headers = { authorization: `Bearer ${key}` };
  const [subscription, usage] = await Promise.all([
    requestJson(`${base}/v1/dashboard/billing/subscription`, { headers, fetchImpl, timeoutMs }),
    requestJson(`${base}/v1/dashboard/billing/usage`, { headers, fetchImpl, timeoutMs }),
  ]);
  if (!subscription.ok || subscription.json?.error) {
    throw new Error(
      subscription.json?.error?.message ||
        subscription.json?.message ||
        pick(lang, `读取额度失败（HTTP ${subscription.status}）`, `could not read the balance (HTTP ${subscription.status})`),
    );
  }
  if (!usage.ok || usage.json?.error) {
    throw new Error(
      usage.json?.error?.message ||
        usage.json?.message ||
        pick(lang, `读取用量失败（HTTP ${usage.status}）`, `could not read the usage (HTTP ${usage.status})`),
    );
  }
  const total = Number(
    subscription.json?.hard_limit_usd ??
      subscription.json?.soft_limit_usd ??
      subscription.json?.system_hard_limit_usd ??
      0,
  );
  const spent = Number(usage.json?.total_usage ?? 0) / 100;
  return { total: Number.isFinite(total) ? total : 0, spent: Number.isFinite(spent) ? spent : 0 };
}

/** auth.usage：返回令牌余额窗口与卡片快捷入口。 */
export async function buildUsage(getAuth, { defaultBase, lang = "zh", cache, fetchImpl = globalThis.fetch } = {}) {
  const auth = await getAuth();
  const key = sanitizeKey(auth?.key);
  if (!key) return { error: pick(lang, "尚未登录", "not signed in"), windows: [] };
  let base;
  try {
    base = baseUrlOf(auth, defaultBase);
  } catch (error) {
    return { error: errorText(error), windows: [] };
  }

  const status = cache
    ? await cache
        .getOr(`status:${base}`, 300_000, () => fetchStatus(base, { fetchImpl }))
        .catch(() => null)
    : await fetchStatus(base, { fetchImpl });
  const actions = actionsFor(base, status, lang);
  const info = quotaInfo(status, lang);

  try {
    const token = await readTokenUsage(base, key, { fetchImpl });
    if (token) {
      if (token.unlimited_quota === true) {
        return {
          plan: String(token.name ?? ""),
          user: "",
          ...(Number(token.expires_at) > 0 ? { until: Number(token.expires_at) * 1000 } : {}),
          windows: [
            {
              name: pick(lang, "令牌额度", "Token quota"),
              display: pick(lang, "不限额度", "Unlimited"),
              aside: true,
            },
          ],
          actions,
        };
      }
      const totalQ = Number(token.total_granted ?? (Number(token.total_available) || 0) + (Number(token.total_used) || 0));
      const usedQ = Number(token.total_used ?? 0);
      const availableQ = Number(token.total_available ?? Math.max(0, totalQ - usedQ));
      const total = amountOf(totalQ, info);
      const spent = amountOf(usedQ, info);
      const left = amountOf(availableQ, info);
      const name = pick(lang, "令牌额度", "Token quota");
      const window =
        total >= 0.01
          ? {
              name,
              used: Math.round(Math.max(0, Math.min(100, (spent / total) * 100)) * 10) / 10,
              amount: spent,
              limit: total,
              unit: info.currency ? info.symbol : pick(lang, "额度", "quota"),
            }
          : {
              name,
              display: `${pick(lang, "剩余", "left")} ${formatAmount(left, info)}`,
              aside: true,
            };
      return {
        plan: String(token.name ?? ""),
        user: "",
        ...(Number(token.expires_at) > 0 ? { until: Number(token.expires_at) * 1000 } : {}),
        windows: [window],
        actions,
      };
    }

    const billing = await readBilling(base, key, { fetchImpl, lang });
    const left = Math.max(0, billing.total - billing.spent);
    const window =
      billing.total >= 0.01
        ? {
            name: pick(lang, "账户余额", "Balance"),
            used: Math.round(Math.max(0, Math.min(100, (billing.spent / billing.total) * 100)) * 10) / 10,
            amount: billing.spent,
            limit: billing.total,
            unit: info.currency ? info.symbol : "$",
          }
        : {
            name: pick(lang, "账户余额", "Balance"),
            display: `${pick(lang, "剩余", "left")} ${formatAmount(left, info)}`,
            aside: true,
          };
    return { plan: String(status?.system_name ?? ""), user: "", windows: [window], actions };
  } catch (error) {
    return { error: errorText(error), windows: [], actions };
  }
}

/** auth.action：卡片快捷按钮打开对应页面。 */
export async function runAction(getAuth, { defaultBase, lang = "zh", fetchImpl = globalThis.fetch } = {}, id) {
  const auth = await getAuth();
  let base;
  try {
    base = baseUrlOf(auth, defaultBase);
  } catch (error) {
    return { message: errorText(error) };
  }
  const status = await fetchStatus(base, { fetchImpl }).catch(() => null);
  const urls = actionUrls(base, status);
  const target = urls[id];
  if (!target) return { message: pick(lang, "未知操作", "unknown action") };
  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    return { message: pick(lang, "链接无效", "invalid link") };
  }
  if (parsed.protocol !== "https:") {
    return {
      message: pick(
        lang,
        `请在浏览器打开：${target}`,
        `Open this page in your browser: ${target}`,
      ),
    };
  }
  return { url: parsed.href };
}

export const ACTION_DEFAULTS = { register: REGISTER_URL, keys: KEYS_URL, topup: TOPUP_URL, docs: DOCS_URL };
