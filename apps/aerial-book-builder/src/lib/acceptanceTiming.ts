/** Preview-only observations, associated with exact responses rather than queries. */
export type TransportTiming = {
  ipcMs: number;
  nativeHttpMs: number | null;
  nativeCallMs?: number | null;
  nativeQueueMs?: number | null;
  wallClock?: IpcWallTiming | null;
  decodeMs: number;
  responseReadyAt: number;
};

export type IpcWallTiming = {
  browserSentAt: number;
  nativeEnteredAt: number;
  nativeFinishedAt: number;
  browserReceivedAt: number;
  consistent: boolean;
  inboundMs: number | null;
  outboundMs: number | null;
};

/** Same-machine diagnostic anchors only; acceptance uses monotonic clocks. */
export function ipcWallTiming({
  browserSentAt,
  browserReceivedAt,
  nativeEnteredAt,
  nativeFinishedAt,
  ipcMs,
  nativeCallMs,
}: {
  browserSentAt: number;
  browserReceivedAt: number;
  nativeEnteredAt: unknown;
  nativeFinishedAt: unknown;
  ipcMs: number;
  nativeCallMs: number | null;
}): IpcWallTiming | null {
  if (
    typeof nativeEnteredAt !== 'number' ||
    typeof nativeFinishedAt !== 'number' ||
    ![browserSentAt, browserReceivedAt, nativeEnteredAt, nativeFinishedAt].every(
      (value) => Number.isFinite(value) && value >= 0,
    )
  )
    return null;
  const inboundMs = nativeEnteredAt - browserSentAt;
  const outboundMs = browserReceivedAt - nativeFinishedAt;
  // Date.now is coarser than native SystemTime. Retain small signed rounding
  // differences; never clamp them into invented positive durations.
  const consistent =
    nativeCallMs !== null &&
    Number.isFinite(nativeCallMs) &&
    nativeCallMs >= 0 &&
    Number.isFinite(ipcMs) &&
    ipcMs >= 0 &&
    browserReceivedAt >= browserSentAt &&
    nativeFinishedAt >= nativeEnteredAt &&
    inboundMs >= -2 &&
    outboundMs >= -2 &&
    Math.abs(browserReceivedAt - browserSentAt - ipcMs) <= 5 &&
    Math.abs(nativeFinishedAt - nativeEnteredAt - nativeCallMs) <= 5;
  return {
    browserSentAt,
    nativeEnteredAt,
    nativeFinishedAt,
    browserReceivedAt,
    consistent,
    inboundMs: consistent ? inboundMs : null,
    outboundMs: consistent ? outboundMs : null,
  };
}
export type ViewTiming = TransportTiming & {
  parseAndValidateMs: number;
  viewReadyAt: number;
};

const responses = new WeakMap<Response, TransportTiming>();
const views = new WeakMap<object, ViewTiming>();

export function observeResponseTiming(response: Response, timing: TransportTiming) {
  responses.set(response, timing);
}

export function observeViewTiming(view: object, response: Response, now: number) {
  const timing = responses.get(response);
  if (timing && now >= timing.responseReadyAt) {
    views.set(view, {
      ...timing,
      parseAndValidateMs: now - timing.responseReadyAt,
      viewReadyAt: now,
    });
  }
}

export function viewTiming(view: object) {
  return views.get(view);
}
