import { readFrame, ScanProblem } from './reader';

function stop(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

const unavailable = 'Camera unavailable. Choose a photo or type the code instead.';

export async function readCamera(video: HTMLVideoElement, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!navigator.mediaDevices?.getUserMedia || document.hidden) throw new ScanProblem(unavailable);

  return new Promise<string>((resolve, reject) => {
    const session = new AbortController();
    const options = { signal: session.signal };
    let active: MediaStream | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const limit = setTimeout(
      () =>
        finish(
          new ScanProblem(
            'No code found in 30 seconds. Try again closer to the label or choose a photo.',
          ),
        ),
      30_000,
    );

    function finish(result: string | Error) {
      if (session.signal.aborted) return;
      session.abort();
      clearTimeout(limit);
      clearTimeout(retry);
      if (active) {
        stop(active);
        video.srcObject = null;
      }
      if (typeof result === 'string') resolve(result);
      else reject(result);
    }

    const interrupted = () =>
      finish(new ScanProblem('Camera stopped. Start it again or choose a photo.'));
    const failed = () => finish(new ScanProblem(unavailable));

    async function inspect() {
      if (session.signal.aborted) return;
      try {
        const code = video.readyState >= 2 ? await readFrame(video) : null;
        if (session.signal.aborted) return;
        if (code !== null) finish(code);
        else retry = setTimeout(inspect, 250);
      } catch {
        failed();
      }
    }

    async function start() {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      });
      // A pending native permission prompt can outlive the dialog.
      if (session.signal.aborted) {
        stop(stream);
        return;
      }
      active = stream;
      const cameras = stream.getVideoTracks();
      if (
        stream.getAudioTracks().length ||
        !cameras.length ||
        cameras.some((track) => track.readyState === 'ended')
      )
        return failed();
      for (const track of cameras) track.addEventListener('ended', interrupted, options);
      video.addEventListener('error', failed, options);
      video.srcObject = stream;
      await video.play();
      await inspect();
    }

    signal.addEventListener(
      'abort',
      () => finish(new DOMException('Cancelled', 'AbortError')),
      options,
    );
    window.addEventListener('blur', interrupted, options);
    window.addEventListener('pagehide', interrupted, options);
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) interrupted();
      },
      options,
    );
    void start().catch((error) =>
      finish(
        new ScanProblem(
          error?.name === 'NotAllowedError'
            ? 'Camera access was denied. Choose a photo or type the code.'
            : unavailable,
        ),
      ),
    );
  });
}
