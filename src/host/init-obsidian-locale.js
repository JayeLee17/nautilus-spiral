import * as OB from "obsidian";
import { setLocale } from "../i18n/index.js";

/**
 * Initialize i18n locale from Obsidian language/moment state before default configs evaluate.
 */
export function initObsidianLocale(ob = OB) {
  const lang = String(ob?.getLanguage?.() || ob?.moment?.locale?.() || "en");
  return setLocale(lang);
}

initObsidianLocale(OB);
