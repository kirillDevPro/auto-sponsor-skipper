/**
 * shared/saveFeedback.js — surface failed storage writes in the active UI.
 * The localized alert is shared by popup and options, never by watch pages.
 */

let dismissTimer;

/**
 * @param {() => Promise<unknown>} write
 * @returns {Promise<boolean>} true only when the write completed.
 */
export async function saveChange(write) {
  const alert = document.getElementById("save-error");
  try {
    await write();
    return true;
  } catch (error) {
    console.warn("[AutoSponsorSkipper] change not saved", error);
    alert.hidden = false;
    clearTimeout(dismissTimer);
    dismissTimer = setTimeout(() => { alert.hidden = true; }, 5000);
    return false;
  }
}
