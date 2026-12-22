// Mutes the Spotify tab while an ad plays.
//
// js/adblock-main.js runs in the page's world and cannot reach the extension, so it
// fires a window event when an ad starts or ends; this script (in the extension's
// world) passes it on to js/background.js, which mutes or unmutes the tab.
function sendAdState(active) {
  try {
    chrome.runtime.sendMessage({ type: 'ad-state', active }).catch(() => {});
  } catch (e) {
    // The extension was reloaded: this old copy of the script can no longer talk to it.
  }
}

window.addEventListener('assume-we-premium:ad-start', () => sendAdState(true));
window.addEventListener('assume-we-premium:ad-end', () => sendAdState(false));

// If the page was reloaded during an ad, the tab may still be muted by us.
sendAdState(false);
