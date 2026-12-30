// Transfer the toolbar's tab ID once to the visible recorder window. No
// history, URL, page content or video is read or retained by this worker.
let launch;
const recorder = chrome.runtime.getURL('record.html');
async function open(tabId) {
  const [existing] = await chrome.runtime.getContexts({ documentUrls: [recorder] });
  if (existing && existing.windowId >= 0) {
    await chrome.windows.update(existing.windowId, { focused: true, state: 'normal' });
    return;
  }
  const created = await chrome.windows.create({
    url: recorder,
    type: 'popup',
    width: 530,
    height: 760,
    focused: true,
  });
  return { tabId, windowId: created.id };
}
chrome.action.onClicked.addListener((tab) => {
  if (launch || tab.incognito || !Number.isInteger(tab.id) || tab.id < 0) return;
  const current = open(tab.id).catch(() => undefined);
  launch = current;
  void current.then((value) => {
    if (!value && launch === current) launch = undefined;
  });
  setTimeout(() => {
    if (launch === current) launch = undefined;
  }, 15000);
});
chrome.runtime.onMessage.addListener((request, sender, reply) => {
  if (
    request !== 'guided-source' ||
    sender.url !== recorder ||
    sender.id !== chrome.runtime.id ||
    sender.frameId !== 0 ||
    !sender.tab ||
    !launch
  )
    return;
  const current = launch;
  void current.then((value) => {
    if (!value || current !== launch || value.windowId !== sender.tab.windowId) return reply(null);
    launch = undefined;
    reply(value.tabId);
  });
  return true;
});
