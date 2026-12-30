// Combined with the verified vendor runtime by assemble.py. The worker receives
// passive data and at most 30 seconds of mono audio. It has no network rights.
let recognizer;
let loading = false;

function stopVoice() {
  self.postMessage({ state: 'failed' });
  self.close();
}

function loadVoice(engine, english) {
  if (
    loading ||
    !(engine instanceof ArrayBuffer) ||
    engine.byteLength !== 15051560 ||
    !(english instanceof ArrayBuffer) ||
    english.byteLength !== 104271045
  )
    throw Error();
  loading = true;
  const library = {
    wasmBinary: new Uint8Array(engine),
    getPreloadedPackage: (_name, size) => {
      if (size !== english.byteLength) throw Error();
      return english;
    },
    print() {},
    printErr() {},
    onAbort: stopVoice,
    onRuntimeInitialized() {
      try {
        const Recognizer = globalThis[Symbol.for('sherpaOnnx.OfflineRecognizer')];
        recognizer = new Recognizer(
          {
            modelConfig: {
              tokens: './tokens.txt',
              provider: 'cpu',
              numThreads: 1,
              debug: 0,
              whisper: {
                encoder: './whisper-encoder.onnx',
                decoder: './whisper-decoder.onnx',
                language: 'en',
                task: 'transcribe',
                tailPaddings: -1,
              },
            },
          },
          library,
        );
        delete library.getPreloadedPackage;
        delete library.wasmBinary;
        self.postMessage({ state: 'ready' });
      } catch {
        stopVoice();
      }
    },
  };
  loadVendorRuntime(library);
}

function transcribe(samples) {
  if (
    !recognizer ||
    !(samples instanceof Float32Array) ||
    samples.length < 4000 ||
    samples.length > 480000 ||
    !samples.every(Number.isFinite)
  )
    throw Error();
  const stream = recognizer.createStream();
  try {
    stream.acceptWaveform(16000, samples);
    samples.fill(0);
    recognizer.decode(stream);
    const text = recognizer.getResult(stream).text;
    if (typeof text !== 'string' || text.length > 1200) throw Error();
    self.postMessage({ state: 'words', text: text.trim() });
  } finally {
    samples.fill(0);
    stream.free();
  }
}

self.onmessage = ({ data }) => {
  try {
    if (data?.action === 'prepare') loadVoice(data.engine, data.english);
    else if (data?.action === 'transcribe') transcribe(data.samples);
    else stopVoice();
  } catch {
    stopVoice();
  }
};
