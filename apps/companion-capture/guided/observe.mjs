// This function is serialized by chrome.scripting. It has no captured values
// or page-world callbacks. CSS comparisons use only the fixed vocabulary.
export function observeControls(session, names) {
  if (
    window.top !== window ||
    !isSecureContext ||
    location.protocol !== 'https:' ||
    document.hidden
  )
    return false;
  const blocked =
    'input[type="password" i],[autocomplete*="password" i],[autocomplete*="one-time-code" i],[autocomplete*="cc-" i]';
  const forbidden = () => document.hidden || !!document.querySelector(blocked);
  if (forbidden()) return false;
  const port = chrome.runtime.connect({ name: session });
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let recording = false;
  const guard = new MutationObserver(() => {
    if (forbidden()) close();
  });
  function close() {
    if (signal.aborted) return;
    recording = false;
    lifetime.abort();
    guard.disconnect();
    port.disconnect();
  }
  function clicked(event) {
    if (!recording || !event.isTrusted || event.button !== 0 || event.detail < 1) return;
    if (forbidden()) return close();
    const origin = event.target;
    if (
      !(origin instanceof Element) ||
      origin.getRootNode() !== document ||
      origin.closest(
        'form,input,textarea,select,option,[contenteditable],[role="textbox"],[role="searchbox"],[role="combobox"],[aria-disabled="true"],[disabled],label,[data-private]',
      )
    )
      return;
    const types = [
      'button,[role="button"]',
      'a[href],[role="link"]',
      '[role="tab"]',
      '[role="menuitem"]',
      'summary',
    ];
    const control = origin.closest(types.join(','));
    if (!control) return;
    const box = control.getBoundingClientRect();
    if (!(box.width > 0 && box.height > 0 && innerWidth > 0 && innerHeight > 0)) return;
    const zone = (center, size) => Math.min(2, Math.max(0, Math.floor((center * 3) / size)));
    const region =
      3 * zone(box.top + box.height / 2, innerHeight) + zone(box.left + box.width / 2, innerWidth);
    const known = names.findIndex((terms) =>
      terms.some((term) => control.matches('[aria-label="' + term + '" i]')),
    );
    const action = known >= 0 ? known : types.findIndex((selector) => control.matches(selector));
    if (action >= 0) port.postMessage(action * 9 + region);
  }
  guard.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['autocomplete', 'type'],
  });
  window.addEventListener('pagehide', close, { signal });
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) close();
    },
    { signal },
  );
  port.onDisconnect.addListener(close);
  port.onMessage.addListener((command) => {
    if (command !== 'begin' || recording || forbidden()) return close();
    recording = true;
    document.addEventListener('click', clicked, { capture: true, signal });
  });
  return true;
}
