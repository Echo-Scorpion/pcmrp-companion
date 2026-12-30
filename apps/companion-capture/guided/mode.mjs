import { actions, addAction, draftSteps } from './actions.mjs';
import { observeControls } from './observe.mjs';
import { maxSteps } from '../limits.mjs';

const interrupted =
  'Practice tab changed, was hidden or contains a protected field. The take was discarded. Close this recorder and start again from the tab.';

export function createGuide({ discard, elapsed, count, unavailable }) {
  const events = [];
  let active,
    expired = false;
  const source = chrome.runtime
    .sendMessage('guided-source')
    .then((tab) => {
      if (!Number.isSafeInteger(tab) || tab < 0) throw Error();
      chrome.tabs.onRemoved.addListener((id) => {
        if (id === tab) invalidate();
      });
      chrome.tabs.onReplaced.addListener((added, removed) => {
        if (removed === tab) invalidate();
      });
      chrome.tabs.onUpdated.addListener((id, change) => {
        if (id === tab && (change.status === 'loading' || Object.hasOwn(change, 'url')))
          invalidate();
      });
      return tab;
    })
    .catch(() => {
      invalidate();
      return null;
    });

  function invalidate() {
    expired = true;
    if (active) discard(interrupted);
    unavailable(interrupted);
  }
  function close() {
    const current = active;
    active = undefined;
    current?.cancel();
    current?.port?.disconnect();
  }
  async function acquire() {
    if (expired || active) throw Error();
    const task = { cancel: () => {} };
    active = task;
    const tabId = await source;
    if (tabId === null || task !== active || expired) throw Error();
    const token = crypto.randomUUID();
    let accept, reject;
    const connected = new Promise((yes, no) => {
      accept = yes;
      reject = no;
    });
    const timer = setTimeout(() => reject(Error()), 8000);
    function onConnect(port) {
      if (port.name !== token) return;
      if (
        active !== task ||
        port.sender?.id !== chrome.runtime.id ||
        port.sender?.tab?.id !== tabId ||
        port.sender.frameId !== 0 ||
        !port.sender.documentId ||
        task.port
      ) {
        port.disconnect();
        return;
      }
      task.port = port;
      port.onDisconnect.addListener(() => {
        if (active === task) invalidate();
      });
      port.onMessage.addListener((code) => {
        if (task !== active || !task.started) return;
        if (addAction(events, code, elapsed())) count(events.length, events.length === maxSteps);
      });
      accept(port.sender.documentId);
    }
    chrome.runtime.onConnect.addListener(onConnect);
    task.cancel = () => reject(Error());
    try {
      const [documentId, result] = await Promise.all([
        connected,
        chrome.scripting
          .executeScript({
            target: { tabId, frameIds: [0] },
            world: 'ISOLATED',
            func: observeControls,
            args: [token, actions.map(([names]) => names)],
          })
          .then((results) => {
            if (results.length !== 1 || results[0].frameId !== 0 || results[0].result !== true)
              throw Error();
            return results[0].documentId;
          }),
      ]);
      if (task !== active || expired || result !== documentId) throw Error();
    } finally {
      chrome.runtime.onConnect.removeListener(onConnect);
      clearTimeout(timer);
    }
    // The same extension document requests and consumes the single-use ID.
    const id = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    if (task !== active || expired || !id) throw Error();
    return navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: id,
          maxWidth: 1920,
          maxHeight: 1080,
          maxFrameRate: 20,
        },
      },
    });
  }
  function begin() {
    const task = active;
    if (!task?.port || expired) return false;
    if (task.started) return true;
    task.started = true;
    try {
      task.port.postMessage('begin');
      return true;
    } catch {
      return false;
    }
  }
  function reset() {
    close();
    events.length = 0;
    if (expired) unavailable(interrupted);
  }
  function microphone(audio = { echoCancellation: true }) {
    if (!active?.port || expired) throw Error();
    return navigator.mediaDevices.getUserMedia({ video: false, audio });
  }
  return {
    acquire,
    begin,
    close,
    reset,
    microphone,
    draft: (duration) => draftSteps(events, duration),
    size: () => events.length,
  };
}
