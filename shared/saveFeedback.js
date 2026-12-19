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
  const saved = document.getElementById("general-saved");
  let success = false;
  try {
    await write();
    success = true;
  } catch (error) {
    console.warn("[AutoSponsorSkipper] change not saved", error);
  }

  // Show one result at a time, even for an immediate retry after failure.
  clearTimeout(dismissTimer);
  alert.hidden = success;
  saved?.classList.toggle("show", success);
  if (!success || saved) {
    dismissTimer = setTimeout(() => {
      alert.hidden = true;
      saved?.classList.remove("show");
    }, success ? 1200 : 5000);
  }
  return success;
}
