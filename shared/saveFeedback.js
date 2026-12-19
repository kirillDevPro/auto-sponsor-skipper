/**
 * shared/saveFeedback.js — surface failed storage writes in the active UI.
 * The localized alert is shared by popup and options, never by watch pages.
 */

let dismissTimer;
const failedEdits = new Set();

/**
 * @param {HTMLElement|string} source - a persistent input or stable list item ID.
 * @param {() => Promise<unknown>} write
 * @returns {Promise<boolean>} true only when the write completed.
 */
export async function saveChange(source, write) {
  const alert = document.getElementById("save-error");
  const saved = document.getElementById("general-saved");
  let success = false;
  try {
    await write();
    success = true;
  } catch (error) {
    console.warn("[AutoSponsorSkipper] change not saved", error);
  }

  // Only a retry of the same edit resolves its failure. For example, a
  // successful click must not hide an error triggered by the preceding blur.
  if (alert.hidden) failedEdits.clear();
  if (success) {
    failedEdits.delete(source);
    if (failedEdits.size) return true;
  } else {
    failedEdits.add(source);
  }
  clearTimeout(dismissTimer);
  alert.hidden = success;
  saved?.classList.toggle("show", success);
  if (!success || saved) {
    dismissTimer = setTimeout(() => {
      alert.hidden = true;
      failedEdits.clear();
      saved?.classList.remove("show");
    }, success ? 1200 : 5000);
  }
  return success;
}
