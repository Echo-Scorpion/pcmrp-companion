// The worker only opens or focuses a visible extension window. It never gets
// a stream, a recording or any information about the user's browsing tabs.
let opening = false;
chrome.action.onClicked.addListener(async () => {
  if (opening) return;
  opening = true;
  try {
    const url = chrome.runtime.getURL('record.html');
    const [existing] = await chrome.runtime.getContexts({ documentUrls: [url] });
    if (existing && existing.windowId >= 0) {
      await chrome.windows.update(existing.windowId, { focused: true, state: 'normal' });
    } else {
      await chrome.windows.create({ url, type: 'popup', width: 520, height: 730, focused: true });
    }
  } finally {
    opening = false;
  }
});
