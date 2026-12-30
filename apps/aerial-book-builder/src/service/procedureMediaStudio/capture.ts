import { canvasAt, type Photo } from './render';
import { UiFailure } from '../interfaceLanguage/issue';
import type { UiKey } from '../interfaceLanguage';

export type Source = 'screen' | 'camera' | 'narrated';
export type Capture = { camera?: MediaStream; stop: () => void; source: Source };
type CameraCountdown = {
  preview: (camera: MediaStream, ready: () => void) => void;
  tick: (camera: MediaStream, remaining: number) => void;
};
export type Shutter = { camera: MediaStream; shoot: (preview: HTMLVideoElement) => void };
export const silentFormat = 'video/webm;codecs=vp8';
export const voiceFormat = 'video/webm;codecs=vp8,opus';
export const recordingLimit = 8 * 1024 * 1024;

const failed = 'Recording did not finish. Check permission and try again, or choose a local file.';
const noVoice =
  'Microphone unavailable. Nothing was kept. Check microphone access and choose Narrate my screen again.';

export class CaptureError extends UiFailure {}

function camera(video: MediaTrackConstraints) {
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { ...video, facingMode: { ideal: 'environment' } },
  });
}

// A still needs no encoder, microphone, or temporary recording. Keep just the
// pixels shown at shutter time, with a finite lifetime even for a late prompt.
export function photograph(signal: AbortSignal, ready: (shutter: Shutter) => void): Promise<Photo> {
  return new Promise((resolve, reject) => {
    let closed = false;
    let stream: MediaStream | undefined;
    const timer = setTimeout(cancel, 120_000);
    function release() {
      closed = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      stream?.getTracks().forEach((track) => {
        track.removeEventListener('ended', cancel);
        track.stop();
      });
    }
    function cancel() {
      if (closed) return;
      release();
      reject(
        new CaptureError('Camera unavailable or preview expired. Check access or choose a photo.'),
      );
    }
    function shoot(view: HTMLVideoElement) {
      if (!stream || closed) return;
      const [track] = stream.getVideoTracks();
      const { videoWidth: w, videoHeight: h } = view;
      if (
        view.srcObject !== stream ||
        track?.readyState !== 'live' ||
        !track.enabled ||
        track.muted ||
        !w ||
        !h ||
        view.readyState < 2
      )
        return cancel();
      try {
        const scale = Math.min(1, 1600 / Math.max(w, h));
        const width = Math.max(1, Math.round(w * scale));
        const height = Math.max(1, Math.round(h * scale));
        const frame = canvasAt(width, height);
        const context = frame.getContext('2d');
        if (!context) return cancel();
        context.drawImage(view, 0, 0, width, height);
        release();
        resolve({ frame, width, height });
      } catch {
        cancel();
      }
    }
    if (signal.aborted) return cancel();
    signal.addEventListener('abort', cancel, { once: true });
    async function start() {
      stream = await camera({ width: { ideal: 1600 }, height: { ideal: 1200 } });
      if (closed) return release();
      const [track] = stream.getVideoTracks();
      if (stream.getTracks().length !== 1 || track?.readyState !== 'live' || !track.enabled)
        return cancel();
      track.addEventListener('ended', cancel);
      ready({ camera: stream, shoot });
    }
    void start().catch(cancel);
  });
}

// Capture only during an explicit take. Both permission requests can settle after
// the user has canceled, stopped sharing or lost access to this editor.
export function record(
  source: Source,
  signal: AbortSignal,
  started: (capture: Capture) => void,
  waitingForVoice?: () => void,
  boundedCamera = false,
  countdown?: CameraCountdown,
): Promise<File> {
  return new Promise((resolve, reject) => {
    const narrated = source === 'narrated';
    const tracks = new Set<MediaStreamTrack>();
    const chunks: Blob[] = [];
    let bytes = 0;
    let done = false;
    let stopping = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let recorder: MediaRecorder | undefined;
    let voice: MediaStreamTrack | undefined;

    function release() {
      for (const track of tracks) {
        track.removeEventListener('ended', ended);
        track.removeEventListener('mute', lostVoice);
        track.removeEventListener('mute', cancel);
        track.stop();
      }
      tracks.clear();
    }
    function finish(error?: UiKey) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      if (recorder) {
        recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch {
            /* Release the device even if the encoder stopped. */
          }
        }
      }
      release();
      if (error || !chunks.length || signal.aborted) reject(new CaptureError(error ?? failed));
      else resolve(new File(chunks, 'recording.webm', { type: 'video/webm' }));
      chunks.length = 0;
    }
    function cancel() {
      finish(failed);
    }
    function lostVoice() {
      finish(noVoice);
    }
    function ended(event: Event) {
      if (event.target === voice) lostVoice();
      else stop();
    }
    function stop() {
      if (done || stopping) return;
      if (!recorder) return cancel();
      if (narrated && (!voice || voice.readyState !== 'live' || voice.muted || !voice.enabled))
        return lostVoice();
      stopping = true;
      clearTimeout(timer);
      timer = setTimeout(cancel, 5_000);
      try {
        recorder.stop();
      } catch {
        cancel();
      } finally {
        release();
      }
    }
    function accept(stream: MediaStream) {
      if (done) {
        stream.getTracks().forEach((track) => track.stop());
        return false;
      }
      stream.getTracks().forEach((track) => tracks.add(track));
      return true;
    }
    async function start() {
      const options = {
        audio: false,
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 20 } },
      };
      const display =
        source === 'camera'
          ? await camera(options.video)
          : await navigator.mediaDevices.getDisplayMedia(options);
      if (!accept(display)) return;
      const [picture] = display.getVideoTracks();
      if (
        display.getTracks().length !== 1 ||
        !picture ||
        picture.readyState !== 'live' ||
        !picture.enabled
      )
        return cancel();
      picture.addEventListener('ended', ended);
      if (source === 'camera') picture.addEventListener('mute', cancel);
      let stream = display;
      if (narrated) {
        waitingForVoice?.();
        let microphone: MediaStream;
        try {
          microphone = await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
        } catch {
          return lostVoice();
        }
        if (!accept(microphone)) return;
        [voice] = microphone.getAudioTracks();
        if (
          microphone.getTracks().length !== 1 ||
          !voice ||
          voice.readyState !== 'live' ||
          voice.muted ||
          !voice.enabled
        )
          return lostVoice();
        voice.addEventListener('ended', ended);
        voice.addEventListener('mute', lostVoice);
        if (picture.readyState !== 'live') return cancel();
        stream = new MediaStream([picture, voice]);
      }
      if (source !== 'camera' || !countdown) return startRecorder(stream);

      // Leave the permission timeout active until the preview renders its first frame.
      // The recorder and its duration limit start only after the last full second.
      const lead = countdown;
      let waiting = true;
      lead.preview(stream, () => {
        if (done || !waiting) return;
        waiting = false;
        clearTimeout(timer);
        let remaining = 3;
        function count() {
          if (done) return;
          if (picture.readyState !== 'live' || picture.muted || !picture.enabled) return cancel();
          try {
            if (remaining === 0) return startRecorder(stream);
            lead.tick(stream, remaining--);
            if (!done) timer = setTimeout(count, 1000);
          } catch {
            cancel();
          }
        }
        count();
      });
    }
    function startRecorder(stream: MediaStream) {
      recorder = new MediaRecorder(
        stream,
        narrated
          ? { mimeType: voiceFormat, videoBitsPerSecond: 900_000, audioBitsPerSecond: 48_000 }
          : {
              mimeType: silentFormat,
              videoBitsPerSecond: boundedCamera && source === 'camera' ? 900_000 : 1_500_000,
            },
      );
      recorder.ondataavailable = ({ data }) => {
        bytes += data.size;
        if ((narrated || (boundedCamera && source === 'camera')) && bytes > recordingLimit)
          return finish('This recording exceeds 8 MiB. Try a shorter take.');
        if (data.size) chunks.push(data);
      };
      recorder.onerror = cancel;
      recorder.onstop = () => finish(stopping ? undefined : failed);
      recorder.start(1000);
      clearTimeout(timer);
      timer = setTimeout(stop, 59_000);
      started({ source, stop, camera: source === 'camera' ? stream : undefined });
    }
    if (signal.aborted) return cancel();
    signal.addEventListener('abort', cancel, { once: true });
    if (source === 'camera') timer = setTimeout(cancel, 120_000);
    void start().catch(cancel);
  });
}
