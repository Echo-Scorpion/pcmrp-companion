// Synthetic desktop workspace. These controls use the application code and its
// installed-pack adapters. No actual service grants are issued in this fixture.
import { createRoot } from 'react-dom/client';
import { questionEditor } from './quiz';
import { longCapture } from './longMovie.mjs';
import { pairedReview } from './pairedReview';
import { OfflineWriting } from '../../src/service/procedureAi/OfflineWriting';
import { OnDeviceTranslation } from '../../src/service/procedureAi/TranslationReview';
import { DictateInstruction } from '../../src/service/procedureMediaStudio/DictateInstruction';
import { StepsFromVideo } from '../../src/service/procedureMediaStudio/StepsFromVideo';
import { ProcedureWriting } from '../../src/service/procedureWriting';
import { newProcedure } from '../../src/service/procedureWork';
import { alignTranslation } from '../../src/service/sopAuthor';

const owner = {
  context: { instance_id: 'practice', actor_sid: 'author' },
  supervise: true,
  procedures: true,
  valid: () => true,
};

function picture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const c = canvas.getContext('2d');
  c.fillStyle = 'white';
  c.fillRect(0, 0, 512, 512);
  c.fillStyle = 'rgb(0,0,234)';
  c.fillRect(80, 80, 330, 330);
  return canvas;
}
const apply = (content, at, items) => {
  window.committed = { content, at, files: items?.map((i) => i.file.type) };
};
function fixture() {
  if (window.view === 'paired') return pairedReview(owner, apply);
  if (window.view === 'quiz') return questionEditor(owner, apply);
  if (window.view === 'recording')
    return <StepsFromVideo owner={owner} draft={newProcedure({})} apply={apply} />;
  if (window.view === 'speech' || window.view === 'unavailable')
    return <DictateInstruction value="Use the workbench." language="en" change={apply} />;
  const draft = newProcedure({});
  draft.title = 'Inspect the bracket.';
  const step = draft.steps[0];
  step.title = 'Part 617894';
  if (window.view === 'translate') {
    step.instruction = 'Count 12 washers.';
    step.warning = 'Do not touch moving parts.';
    const local = {
      title: '',
      language: 'es',
      steps: [alignTranslation({ expected: 'Texto guardado.' }, step)],
    };
    return <OnDeviceTranslation owner={owner} draft={draft} local={local} apply={apply} />;
  }
  step.instruction = 'Um, chekc teh blue lable on TB-30.';
  step.fields = [{ label: 'Key points', text: 'Check the blue label.' }];
  step.photo = {
    mime: 'image/png',
    alt: 'Sample label',
    data: picture().toDataURL().split(',')[1],
  };
  return <ProcedureWriting active={0} draft={draft} apply={apply} />;
}

window.longCapture = (input) => longCapture(input, window.pcm);
window.soundtrack = async () => {
  // Route generated samples to a new media stream, never speakers.
  const context = new AudioContext({ sampleRate: 48000 });
  const raw = atob(window.pcm);
  const data = Uint8Array.from(raw, (x) => x.charCodeAt(0));
  const view = new DataView(data.buffer);
  const samples = context.createBuffer(1, data.byteLength / 2, 16000);
  const mono = samples.getChannelData(0);
  for (let i = 0; i < mono.length; i++) mono[i] = view.getInt16(i * 2, true) / 32768;
  const source = context.createBufferSource(),
    sink = context.createMediaStreamDestination();
  source.buffer = samples;
  source.connect(sink);
  await context.resume();
  source.onended = () => {
    window.spoken = true;
  };
  source.start(context.currentTime + 0.24);
  window.sound = context;
  window.tracks = sink.stream.getTracks();
  return sink.stream;
};

window.demonstration = async (input) => {
  const canvas = picture();
  const c = canvas.getContext('2d');
  const screen = canvas.captureStream(10);
  const live = await window.soundtrack();
  const tracks = [...screen.getTracks(), ...live.getTracks()];
  const movie = new MediaStream(tracks);
  const video = new MediaRecorder(movie, { mimeType: 'video/webm;codecs=vp8,opus' });
  const frames = [];
  video.ondataavailable = ({ data }) => frames.push(data);
  const done = new Promise((resolve) => {
    video.onstop = resolve;
  });
  video.start();
  const start = performance.now();
  for (;;) {
    c.fillStyle = 'white';
    c.fillRect(0, 430, 512, 82);
    c.fillStyle = 'black';
    c.font = '24px sans-serif';
    c.fillText('Example ' + Math.floor((performance.now() - start) / 100), 12, 486);
    if (window.spoken) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  video.stop();
  await done;
  tracks.forEach((t) => t.stop());
  await window.sound.close();
  const files = new DataTransfer();
  files.items.add(new File(frames, 'practice.webm', { type: 'video/webm' }));
  input.files = files.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
};
createRoot(document.querySelector('main')).render(
  <OfflineWriting owner={owner}>{fixture()}</OfflineWriting>,
);
