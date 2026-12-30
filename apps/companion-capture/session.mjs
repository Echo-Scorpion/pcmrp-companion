import { maxDuration, maxSteps, maxVideo } from './limits.mjs';

const mimeType = 'video/webm;codecs=vp8';
const narratedType = 'video/webm;codecs=vp8,opus';
const failed = 'Could not finish this recording. Nothing was kept.';
const release = (stream) => stream?.getTracks().forEach((track) => track.stop());

// Lives only in the visible recording window. Each chooser request has its
// own ticket so cancelling while the browser prompt is open is final.
export class Recorder {
  #report;
  #phase = 'idle';
  #ticket = 0;
  #stream;
  #recorder;
  #since = 0;
  #timer;
  #parts = [];
  #bytes = 0;
  #starts = [];

  constructor(report) {
    this.#report = report;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && !['idle', 'review'].includes(this.#phase))
        this.discard('Capture cancelled because the recorder was hidden.');
    });
    window.addEventListener('pagehide', () => this.discard());
    document.addEventListener('freeze', () => this.discard());
  }

  #show(phase, message = '', video) {
    this.#phase = phase;
    this.#report({ phase, message, stream: this.#stream, starts: [...this.#starts], video });
  }

  #lost = () => this.discard('The shared picture was interrupted. Start again.');
  #ended = () => {
    if (this.#phase === 'recording') this.stop();
    else this.discard('Sharing stopped.');
  };

  #release() {
    clearTimeout(this.#timer);
    const stream = this.#stream;
    this.#stream = undefined;
    if (!stream) return;
    for (const track of stream.getTracks()) {
      track.removeEventListener('ended', this.#ended);
      track.removeEventListener('ended', this.#lost);
      track.removeEventListener('mute', this.#lost);
    }
    stream.removeEventListener?.('addtrack', this.#lost);
    stream.removeEventListener?.('removetrack', this.#lost);
    release(stream);
  }

  #reset() {
    this.#ticket++;
    this.#release();
    const recorder = this.#recorder;
    this.#recorder = undefined;
    if (recorder) {
      recorder.onstop = recorder.ondataavailable = recorder.onerror = null;
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          /* Already stopped by the browser. */
        }
      }
    }
    this.#parts = [];
    this.#bytes = 0;
  }

  discard(message = '') {
    this.#reset();
    this.#starts = [];
    this.#show('idle', message);
  }

  async choose(acquireTab, area = 'window') {
    // Only the dedicated screen flow may request or accept a monitor.
    const screen = !acquireTab && area === 'monitor';
    if (this.#phase !== 'idle' || document.hidden) return;
    if (
      !(acquireTab || navigator.mediaDevices?.getDisplayMedia) ||
      !globalThis.MediaRecorder?.isTypeSupported?.(mimeType)
    )
      return this.discard('Use a browser with tab sharing and VP8 WebM recording.');
    const ticket = ++this.#ticket;
    this.#show('asking');
    this.#timer = setTimeout(
      () => this.discard('The share prompt expired. Choose again.'),
      120_000,
    );
    try {
      const stream = acquireTab
        ? await acquireTab()
        : await navigator.mediaDevices.getDisplayMedia({
            video: {
              displaySurface: screen ? 'monitor' : 'browser',
              width: { ideal: 1280, max: 1920 },
              height: { ideal: 720, max: 1080 },
              frameRate: { ideal: 15, max: 24 },
            },
            audio: false,
            selfBrowserSurface: 'exclude',
            monitorTypeSurfaces: screen ? 'include' : 'exclude',
            surfaceSwitching: 'exclude',
            systemAudio: 'exclude',
          });
      if (ticket !== this.#ticket) return release(stream);
      clearTimeout(this.#timer);
      this.#stream = stream;
      const [track] = stream.getVideoTracks();
      if (
        document.hidden ||
        !track ||
        stream.getTracks().length !== 1 ||
        track.readyState !== 'live' ||
        !track.enabled ||
        !(
          acquireTab ? [undefined, 'browser'] : screen ? ['monitor'] : ['browser', 'window']
        ).includes(track.getSettings().displaySurface)
      )
        return this.discard(
          screen
            ? 'Choose one entire screen without system audio.'
            : 'Choose one browser tab or application window without audio.',
        );
      track.addEventListener('ended', this.#ended);
      track.addEventListener('mute', this.#lost);
      stream.addEventListener?.('addtrack', this.#lost);
      stream.addEventListener?.('removetrack', this.#lost);
      this.#timer = setTimeout(() => this.discard('Preview closed after two minutes.'), 120_000);
      this.#show('ready');
    } catch {
      if (ticket === this.#ticket)
        this.discard(
          acquireTab
            ? 'Cannot preview this tab. Use a visible HTTPS practice page without protected fields. Close this recorder and try again from the toolbar.'
            : 'No picture was shared. You can choose again.',
        );
    }
  }

  start() {
    if (this.#phase !== 'ready') return;
    this.#begin(false);
  }

  async narrate(request) {
    if (this.#phase !== 'ready' || document.hidden) return;
    const message =
      'Microphone unavailable. Nothing was kept. Try a silent recording or check microphone access.';
    if (!MediaRecorder.isTypeSupported(narratedType)) return this.discard(message);
    const ticket = this.#ticket;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.discard(message), 60000);
    this.#show('microphone');
    let voice;
    try {
      voice = await request();
      if (ticket !== this.#ticket) return release(voice);
      const [mic] = voice.getAudioTracks();
      if (
        document.hidden ||
        !mic ||
        voice.getTracks().length !== 1 ||
        mic.readyState !== 'live' ||
        !mic.enabled ||
        mic.muted
      )
        throw Error();
      const old = this.#stream;
      const combined = new MediaStream([old.getVideoTracks()[0], mic]);
      old.removeEventListener('addtrack', this.#lost);
      old.removeEventListener('removetrack', this.#lost);
      this.#stream = combined;
      combined.addEventListener('addtrack', this.#lost);
      combined.addEventListener('removetrack', this.#lost);
      mic.addEventListener('ended', this.#lost);
      mic.addEventListener('mute', this.#lost);
      this.#begin(true);
    } catch {
      release(voice);
      if (ticket === this.#ticket) this.discard(message);
    }
  }

  #begin(narrated) {
    const stream = this.#stream;
    const [track] = stream.getVideoTracks();
    if (
      document.hidden ||
      !track ||
      track.readyState !== 'live' ||
      !track.enabled ||
      track.muted ||
      stream.getTracks().length !== (narrated ? 2 : 1)
    )
      return this.#lost();
    clearTimeout(this.#timer);
    try {
      const recorder = new MediaRecorder(stream, {
        mimeType: narrated ? narratedType : mimeType,
        videoBitsPerSecond: 1_100_000,
      });
      this.#recorder = recorder;
      recorder.onerror = () => this.discard(failed);
      recorder.ondataavailable = ({ data }) => {
        this.#bytes += data.size;
        if (this.#bytes > maxVideo)
          return this.discard('The recording exceeded 192 MiB. Try a shorter demonstration.');
        if (data.size) this.#parts.push(data);
      };
      recorder.onstop = () => {
        if (document.hidden || this.#phase !== 'finishing' || !this.#bytes)
          return this.discard(failed);
        const video = new Blob(this.#parts, { type: 'video/webm' });
        this.#reset();
        this.#show('review', '', video);
      };
      recorder.start(1000);
      this.#since = performance.now();
      this.#starts = [0];
      // Leave room for the encoder's final frame at the 20-minute limit.
      this.#timer = setTimeout(() => this.stop(), maxDuration - 500);
      this.#show('recording');
    } catch {
      this.discard(failed);
    }
  }

  elapsed() {
    return Math.max(0, Math.floor(performance.now() - this.#since));
  }

  mark() {
    if (this.#phase !== 'recording' || this.#starts.length >= maxSteps) return;
    const now = this.elapsed();
    if (now >= maxDuration) return this.stop();
    if (now - this.#starts.at(-1) < 250) return;
    this.#starts.push(now);
    this.#show('recording');
  }

  stop() {
    if (this.#phase !== 'recording') return;
    if (document.hidden) return this.discard();
    this.#phase = 'finishing';
    try {
      // The browser's own Stop sharing may have queued the last data already.
      if (this.#recorder.state !== 'inactive') this.#recorder.stop();
      this.#release();
      this.#timer = setTimeout(() => this.discard(failed), 5000);
      this.#show('finishing');
    } catch {
      this.discard(failed);
    }
  }
}
