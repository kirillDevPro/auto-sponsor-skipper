/**
 * shared/saveFeedback.js — surface failed storage writes in the active UI.
 * The localized alert is shared by popup and options, never by watch pages.
 */

let dismissTimer;
const failedControls = new Set();

/**
 * @param {HTMLElement} control - the control responsible for this change.
 * @param {() => Promise<unknown>} write
 * @returns {Promise<boolean>} true only when the write completed.
 */
export async function saveChange(control, write) {
  const alert = document.getElementById("save-error");
  const saved = document.getElementById("general-saved");
  let success = false;
  try {
    await write();
    success = true;
  } catch (error) {
    console.warn("[AutoSponsorSkipper] change not saved", error);
  }

  // Only a retry of the same control resolves its failure. For example, a
  // successful click must not hide an error triggered by the preceding blur.
  if (alert.hidden) failedControls.clear();
  if (success) {
    failedControls.delete(control);
    if (failedControls.size) return true;
  } else {
    failedControls.add(control);
  }
  clearTimeout(dismissTimer);
  alert.hidden = success;
  saved?.classList.toggle("show", success);
  if (!success || saved) {
    dismissTimer = setTimeout(() => {
      alert.hidden = true;
      failedControls.clear();
      saved?.classList.remove("show");
    }, success ? 1200 : 5000);
  }
  return success;
}
