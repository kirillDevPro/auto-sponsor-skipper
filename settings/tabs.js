/**
 * settings/tabs.js — the options-page tab switcher. Toggles the `.active` class
 * on the tab buttons and their matching panels (data-tab <-> data-panel), and
 * keeps aria-selected in sync. Purely presentational — no storage, no settings.
 * Defaults to whichever tab/panel already carries `.active` in the HTML.
 */

/**
 * Bind clicks and keyboard navigation. Only the selected tab belongs in the
 * normal Tab sequence, with arrows, Home and End moving within the tab list.
 * @returns {void}
 * @sideEffects Adds click listeners and updates tab/panel classes plus aria state.
 */
export function initTabs() {
  const tabs = Array.from(document.querySelectorAll(".tabs .tab"));
  const panels = Array.from(document.querySelectorAll(".tab-panel"));
  if (!tabs.length || !panels.length) return;

  /**
   * Show the panel for `name` and mark its tab selected; hide the rest.
   * @param {string} name - data-tab/data-panel name to activate.
   * @returns {void}
   * @sideEffects Updates tab and panel DOM state.
   */
  function activate(name) {
    for (const tab of tabs) {
      const on = tab.dataset.tab === name;
      tab.classList.toggle("active", on);
      tab.tabIndex = on ? 0 : -1;
      tab.setAttribute("aria-selected", on ? "true" : "false");
    }
    for (const panel of panels) {
      panel.classList.toggle("active", panel.dataset.panel === name);
    }
  }

  const initial = tabs.find((tab) => tab.classList.contains("active")) || tabs[0];
  activate(initial.dataset.tab);
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener("click", () => activate(tab.dataset.tab));
    tab.addEventListener("keydown", (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      let next;
      switch (event.key) {
        case "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break;
        case "ArrowRight": next = (index + 1) % tabs.length; break;
        case "Home": next = 0; break;
        case "End": next = tabs.length - 1; break;
        default: return;
      }
      event.preventDefault();
      activate(tabs[next].dataset.tab);
      tabs[next].focus();
    });
  }
}
