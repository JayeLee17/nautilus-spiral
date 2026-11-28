import { ZH_MESSAGES } from "./zh.js";
import { EN_MESSAGES } from "./en.js";

const PACKS = {
  zh: { ...ZH_MESSAGES },
  en: { ...EN_MESSAGES },
};

let currentLocale = "en";

/**
 * Normalize a language tag (e.g. "zh-CN", "zh-TW", "en-US") to a supported locale code.
 */
export function normalizeLocale(lang) {
  const s = String(lang || "").trim().toLowerCase();
  if (s.startsWith("zh")) return "zh";
  if (PACKS[s]) return s;
  const base = s.split(/[-_]/)[0];
  if (PACKS[base]) return base;
  return "en";
}

/**
 * Set active UI locale and return the normalized locale code.
 */
export function setLocale(lang) {
  currentLocale = normalizeLocale(lang);
  return currentLocale;
}

/**
 * Return the active UI locale code ("zh" | "en" | ...).
 */
export function getLocale() {
  return currentLocale;
}

/**
 * Return true when active UI locale is Chinese.
 */
export function isZh() {
  return currentLocale === "zh";
}

/**
 * Register or extend locale message dictionaries at runtime (e.g., local-only features or new languages).
 */
export function registerMessages(locale, messages) {
  const code = normalizeLocale(locale) === "zh" ? "zh" : (String(locale || "").trim().toLowerCase() || "en");
  PACKS[code] = { ...(PACKS[code] || {}), ...(messages || {}) };
}

/**
 * Return direct access to a locale message dictionary (for testing and tooling).
 */
export function getMessages(locale = currentLocale) {
  return PACKS[normalizeLocale(locale)] || {};
}

/**
 * Bilingual inline selector preserved for local-only extensions and dynamic pairs.
 */
export function T(zh, en) {
  return isZh() ? zh : en;
}

/**
 * Translate a structured key from the active locale pack with optional `{name}` interpolation.
 */
export function t(key, params) {
  const pack = PACKS[currentLocale] || PACKS.en;
  let tpl = pack[key];
  if (tpl == null) tpl = PACKS.en[key];
  if (tpl == null) tpl = PACKS.zh[key];
  if (tpl == null) return String(key);
  if (typeof tpl === "function") return tpl(params || {});
  if (!params) return tpl;
  return String(tpl).replace(/\{([A-Za-z0-9_]+)\}/g, (_, k) => (params[k] == null ? "" : String(params[k])));
}
