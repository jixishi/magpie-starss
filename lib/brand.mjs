// Starss API 的品牌、默认地址与站点入口。
export const PROVIDER_ID = "starss";
export const PROVIDER_NAME = "Starss API";
export const DEFAULT_BASE_URL = "https://api.starss.cc";
export const SITE_URL = DEFAULT_BASE_URL;
export const REGISTER_URL = `${DEFAULT_BASE_URL}/register`;
export const KEYS_URL = `${DEFAULT_BASE_URL}/keys`;
export const DOCS_URL = `${DEFAULT_BASE_URL}/docs/`;
export const PRICING_URL = `${DEFAULT_BASE_URL}/pricing`;
export const TOPUP_URL = `${DEFAULT_BASE_URL}/topup`;
export const PLUGIN_REPO = "github:jixishi/magpie-starss";
export const PLUGIN_DEEP_LINK = `magpie://plugin?name=${encodeURIComponent(PLUGIN_REPO)}`;
export const PLUGIN_SHARE_URL = "https://usemagpie.ai/p/github/jixishi/magpie-starss";
export const PLUGIN_VERSION = "0.1.1";
export const USER_AGENT = `magpie-starss/${PLUGIN_VERSION}`;
