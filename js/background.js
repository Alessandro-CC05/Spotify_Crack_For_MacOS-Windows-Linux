// Mutes the Spotify tab while an ad plays (see js/ad-mute.js).
// Only unmutes a tab that this extension muted, never one the user muted.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (!message || message.type !== 'ad-state' || !sender.tab) return;
  const tab = sender.tab;
  const muted = tab.mutedInfo || {};

  if (message.active) {
    if (!muted.muted) chrome.tabs.update(tab.id, { muted: true }).catch(() => {});
  } else if (muted.muted && muted.reason === 'extension' && muted.extensionId === chrome.runtime.id) {
    chrome.tabs.update(tab.id, { muted: false }).catch(() => {});
  }
});
