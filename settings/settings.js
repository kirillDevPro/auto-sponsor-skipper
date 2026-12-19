/**
 * settings/settings.js — options-page orchestrator. Localizes the static HTML
 * and initializes every section from one settings snapshot.
 */

import { localizePage, onLanguageChange } from "../shared/i18n.js";
import { loadPageSettings } from "../shared/settingsStore.js";
import { initTabs } from "./tabs.js";
import { initGlobal } from "./global.js";
import { initWhitelist } from "./whitelist.js";
import { initStatistics } from "./statistics.js";

(async () => {
  const settings = await loadPageSettings();
  localizePage(document, settings.language);
  initTabs();
  const sections = [initGlobal(settings), initWhitelist(settings.language), initStatistics(settings.language)];
  onLanguageChange(settings.language, (language) => {
    localizePage(document, language);
    for (const updateLanguage of sections) updateLanguage(language);
  });
})();
