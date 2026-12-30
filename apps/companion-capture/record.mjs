import { splitAt, timedSteps, writeCapture } from './format.mjs';
import { maxSteps } from './limits.mjs';
import { Recorder } from './session.mjs';
import { createGuide } from './mode.mjs';

const el = (id) => document.getElementById(id);
const player = el('preview');
const status = {
  idle: 'Ready',
  asking: 'Choose a source',
  microphone: 'Microphone requested',
  ready: 'Preview only',
  recording: '● Recording',
  finishing: 'Stopping…',
  review: 'Stopped',
};
const tips = {
  idle: '',
  asking: 'Confirm a tab or window in the browser chooser.',
  microphone: 'Allow microphone access to start recording or cancel to discard the take.',
  ready:
    'Check the shared picture. Keep this recorder visible beside your work. Hiding it cancels capture.',
  recording: 'Mark each new action. Stop when finished. Hiding this window discards the take.',
  finishing: 'Preparing a local preview…',
  review: '',
};
let tick, review;
const warn = (message) => {
  el('error').textContent = message;
};
const label = (ms) => {
  const seconds = Math.floor(ms / 1000);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
};
const recorder = new Recorder(render);
let expired = false;
const guide = createGuide({
  discard: (message) => recorder.discard(message),
  elapsed: () => recorder.elapsed(),
  count: (size, full) => {
    el('count').textContent = full
      ? '40 steps · Further clicks will not be marked'
      : size + ' / 40 actions';
  },
  unavailable: (message) => {
    expired = true;
    el('choose').disabled = el('practice').disabled = true;
    if (!document.body.dataset.phase || document.body.dataset.phase === 'idle') warn(message);
  },
});
if (guide) {
  document.title = 'Companion Capture · Guided tab';
  el('guided').hidden = false;
  el('scope').hidden = true;
  el('chooser-note').hidden = true;
  el('heading').textContent = 'Draft steps from this tab';
  el('choose').textContent = 'Preview practice tab';
  el('choose').disabled = true;
  el('practice').onchange = () => {
    el('choose').disabled = expired || !el('practice').checked;
  };
  el('limits').textContent = 'One visible HTTPS tab · 20 minutes or 192 MiB · No sound by default';
  tips.asking = 'Preparing this tab only. No recording has started.';
  tips.ready =
    'Check the picture. Keep this window and your tab visible. Navigating away or hiding either discards the take.';
  tips.recording =
    'Clicks on supported controls become draft steps. Stop before switching pages. Hiding this window or the practice tab discards the take.';
}

function clearPreview() {
  review?.task.abort();
  if (review) URL.revokeObjectURL(review.url);
  review = undefined;
  el('markers').replaceChildren();
  player.pause();
  player.srcObject = null;
  player.removeAttribute('src');
  player.load();
}

function render({ phase, message, stream, starts, video }) {
  clearInterval(tick);
  const live = phase === 'recording';
  const reviewing = phase === 'review';
  document.body.dataset.phase = phase;
  el('state').textContent = status[phase];
  el('tip').textContent = tips[phase];
  el('saved').textContent = '';
  warn(message);
  el('intro').hidden = phase !== 'idle';
  el('player').hidden = !stream && !reviewing;
  el('start').hidden = phase !== 'ready';
  el('start').disabled = true;
  el('stop').hidden = el('mark').hidden = !live;
  el('mark').disabled = starts.length >= maxSteps;
  el('review').hidden = true;
  el('narration').hidden = phase !== 'ready';
  el('inputs').hidden = phase !== 'ready' || !el('voice').checked;
  if (phase !== 'ready') {
    previewReady = false;
    clearInputs();
  }
  if (phase === 'idle') {
    el('monitor').checked = el('voice').checked = el('practice').checked = false;
    el('start').textContent = 'Start recording';
    el('auto-summary').hidden = true;
    el('auto-summary').textContent = '';
    if (!guide) el('choose').textContent = 'Choose a tab or window';
  }
  if (live) {
    const area = !guide && el('monitor').checked ? 'Entire screen' : 'Recording';
    el('state').textContent =
      '● ' + area + (el('voice').checked ? ' · Microphone on' : ' · Silent');
  }
  if (guide) {
    el('mark').hidden = true;
    if (phase === 'idle') {
      guide.reset();
      el('choose').disabled = true;
    }
    if (phase === 'finishing' || reviewing) guide.close();
    if (live && !guide.begin())
      return recorder.discard('The practice tab changed. Nothing was kept.');
  }
  el('cancel').hidden = phase === 'idle';
  el('cancel').textContent = reviewing ? 'Discard recording' : 'Cancel';
  el('count').textContent = live ? starts.length + ' / 40 steps' : '';
  if (guide && live) el('count').textContent = '0 / 40 actions';
  el('time').textContent = '';
  player.muted = !reviewing;
  player.controls = reviewing;
  if (stream) {
    if (player.srcObject !== stream) {
      player.srcObject = stream;
      player
        .play()
        .then(() => {
          if (player.srcObject === stream && document.body.dataset.phase === 'ready') {
            previewReady = true;
            startState();
          }
        })
        .catch(() => {
          if (player.srcObject === stream)
            recorder.discard('Preview unavailable. Try sharing another tab.');
        });
    }
    if (live) {
      const refresh = () => {
        el('time').textContent = label(recorder.elapsed()) + ' / 20:00';
      };
      refresh();
      tick = setInterval(refresh, 250);
    }
  } else clearPreview();
  if (reviewing) void openReview(video, starts);
}

function until(event, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(fail, 12000);
    function cleanup() {
      clearTimeout(timer);
      player.removeEventListener('error', fail);
      signal.removeEventListener('abort', fail);
      player.removeEventListener(event, done);
    }
    function done() {
      cleanup();
      resolve();
    }
    function fail() {
      cleanup();
      reject(Error('The recording could not be timed. Try recording again.'));
    }
    player.addEventListener('error', fail);
    player.addEventListener(event, done);
    signal.addEventListener('abort', fail, { once: true });
  });
}

async function openReview(video, starts) {
  const task = new AbortController();
  const { signal } = task;
  const take = { video, task, url: URL.createObjectURL(video), duration: 0, steps: [] };
  review = take;
  el('tip').textContent = 'Checking playback time…';
  try {
    const loaded = until('loadeddata', signal);
    player.src = take.url;
    await loaded;
    signal.throwIfAborted();
    // Chromium's raw WebM streams may lack duration until the last frame is decoded.
    if (player.duration === Infinity) {
      for (const pos of [1e9, 0]) {
        player.currentTime = pos;
        if (player.seeking) await until('seeked', signal);
        signal.throwIfAborted();
      }
    }
    take.duration = Math.floor(player.duration * 1000);
    take.steps = timedSteps(starts, take.duration);
    if (take.steps.length !== starts.length)
      warn('A mark after the last frame was skipped. Review the final step.');
    if (guide) {
      const proposed = guide.draft(take.duration);
      if (proposed.length) take.steps = proposed;
      el('auto-summary').hidden = false;
      el('auto-summary').textContent =
        (proposed.length
          ? 'Check every action, location and result. Add missing work and correct any guessed wording.'
          : 'No supported clicks were detected. Add steps and describe the work before saving.') +
        (guide.size() >= maxSteps ? ' Only the first 40 actions were drafted.' : '') +
        (guide.size() > proposed.length ? ' A click after the last frame was skipped.' : '');
    }
    if (el('voice').checked) {
      el('auto-summary').hidden = false;
      el('auto-summary').textContent +=
        ' Both downloads include narration. Listen for private details too.';
    }
    el('time').textContent = label(take.duration);
    el('tip').textContent = '';
    el('review').hidden = false;
    lock(false);
    displaySteps();
  } catch {
    if (!signal.aborted) {
      el('tip').textContent = '';
      warn('Could not read this video timing. Discard the recording and try another take.');
    }
  }
}

function displaySteps() {
  const { steps, duration } = review;
  el('count').textContent = steps.length + ' / 40 steps';
  el('split').disabled = steps.length >= maxSteps;
  el('saved').textContent = '';
  const rows = steps.map((step, index) => {
    const row = el('step').content.firstElementChild.cloneNode(true);
    row.querySelector('h3').textContent = 'Step ' + (index + 1);
    const remove = row.querySelector('[data-action=remove]');
    remove.disabled = steps.length === 1;
    remove.onclick = () => {
      steps.splice(index, 1);
      warn('');
      displaySteps();
    };
    row.querySelector('[data-action=jump]').onclick = () => {
      if (!(step.from >= 0 && step.from < duration))
        return warn('Check the start time for this step.');
      player.pause();
      player.currentTime = step.from / 1000;
      player.scrollIntoView({ block: 'center' });
    };
    for (const input of row.querySelectorAll('input,textarea')) {
      const key = input.name;
      const seconds = input.type === 'number';
      if (seconds) input.max = String(duration / 1000);
      input.value = seconds ? String(step[key] / 1000) : step[key];
      input.oninput = () => {
        step[key] = seconds
          ? /^\d+(?:\.\d{1,3})?$/.test(input.value)
            ? Math.round(Number(input.value) * 1000)
            : NaN
          : input.value;
        warn('');
        el('saved').textContent = '';
      };
    }
    return row;
  });
  el('markers').replaceChildren(...rows);
}

function lock(busy) {
  el('markers').disabled = el('save').disabled = el('raw').disabled = busy;
  el('split').disabled = busy || review.steps.length >= maxSteps;
}

function download(blob, name) {
  const anchor = document.createElement('a');
  anchor.href = URL.createObjectURL(blob);
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 5000);
  el('saved').textContent =
    'Check Downloads for ' + name + '. Keep the file in an approved location.';
}
// Keep device IDs inside this recorder and discard the choices on every take.
// A device scan may prompt the user. A late result can never rearm the next take.
const requestVoice = (audio) =>
  guide ? guide.microphone(audio) : navigator.mediaDevices.getUserMedia({ video: false, audio });
const note = el('device-note').textContent;
let selection = 0;
let inputs = [];
let scanning = false;
let probing;
let previewReady = false;

function startState() {
  el('start').disabled = scanning || !previewReady || document.body.dataset.phase !== 'ready';
}
function clearInputs() {
  selection++;
  stopInput(probing);
  probing = undefined;
  inputs = [];
  scanning = false;
  el('device').replaceChildren(new Option('System default'));
  el('list').disabled = el('device').disabled = false;
  el('device-note').textContent = note;
  startState();
}
function stopInput(stream) {
  stream?.getTracks().forEach((track) => track.stop());
}
el('list').onclick = async () => {
  if (scanning || !el('voice').checked || document.body.dataset.phase !== 'ready') return;
  const current = ++selection;
  const active = () => current === selection && !document.hidden;
  let probe;
  scanning = true;
  el('list').disabled = el('device').disabled = true;
  el('device-note').textContent = 'Waiting for microphone access…';
  startState();
  try {
    probe = await requestVoice({ echoCancellation: true });
    if (!active()) return;
    probing = probe;
    if (!probe.getAudioTracks().length) throw Error();
    const available = await navigator.mediaDevices.enumerateDevices();
    if (!active()) return;
    inputs = available.filter(
      (d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default',
    );
    el('device').replaceChildren(
      new Option('System default'),
      ...inputs.map((d, i) => new Option(d.label || 'Microphone ' + (i + 1))),
    );
    el('device-note').textContent = inputs.length
      ? 'Choose the microphone to use for this recording.'
      : 'Only the default microphone is available.';
  } catch {
    if (active())
      el('device-note').textContent =
        'Could not list microphones. Check access, try the default or turn narration off.';
  } finally {
    stopInput(probe);
    if (probing === probe) probing = undefined;
    if (active()) {
      scanning = false;
      el('list').disabled = el('device').disabled = false;
      startState();
    }
  }
};
el('monitor').onchange = () => {
  if (!guide)
    el('choose').textContent = el('monitor').checked
      ? 'Choose an entire screen'
      : 'Choose a tab or window';
};
el('choose').onclick = () => {
  if (guide && (expired || !el('practice').checked)) return;
  const full = !guide && el('monitor').checked;
  if (!guide) {
    tips.asking = full
      ? 'Choose one screen without audio.'
      : 'Confirm a tab or window in the browser chooser.';
    tips.ready = full
      ? 'Entire screen selected. Keep private details off this display. Move the recorder to a second screen if available.'
      : 'Check the shared picture. Keep this recorder visible beside your work. Hiding it cancels capture.';
  }
  void recorder.choose(guide?.acquire, full ? 'monitor' : 'window');
};
el('voice').onchange = () => {
  clearInputs();
  el('inputs').hidden = !el('voice').checked;
  el('start').textContent = el('voice').checked
    ? 'Allow microphone and start recording'
    : 'Start recording';
};
el('start').onclick = () => {
  if (scanning || !previewReady) return;
  if (!el('voice').checked) return recorder.start();
  const id = inputs[el('device').selectedIndex - 1]?.deviceId;
  if (el('device').selectedIndex && !id) return;
  void recorder.narrate(async () => {
    const stream = await requestVoice({
      echoCancellation: true,
      ...(id && { deviceId: { exact: id } }),
    });
    if (id && stream.getAudioTracks()[0]?.getSettings().deviceId !== id) {
      stopInput(stream);
      throw Error();
    }
    return stream;
  });
};
el('stop').onclick = () => recorder.stop();
el('mark').onclick = () => recorder.mark();
el('cancel').onclick = () => recorder.discard();
el('split').onclick = () => {
  player.pause();
  const at = Math.floor(player.currentTime * 1000);
  try {
    review.steps = splitAt(review.steps, at, review.duration);
    warn('');
    displaySteps();
    const index = review.steps.findIndex((step) => step.from === at);
    el('markers').children[index].querySelector('[name=title]').select();
  } catch (error) {
    warn(error.message);
  }
};
el('raw').onclick = () => download(review.video, 'procedure.webm');
el('save').onclick = async () => {
  const { video, duration, steps, task } = review;
  lock(true);
  warn('');
  el('saved').textContent = 'Checking the video and steps…';
  try {
    const file = await writeCapture(video, duration, steps, task.signal);
    task.signal.throwIfAborted();
    download(file, 'procedure.pcmrpcap');
  } catch (error) {
    if (!task.signal.aborted) {
      el('saved').textContent = '';
      warn(error.message);
    }
  } finally {
    if (!task.signal.aborted) lock(false);
  }
};
