// Open from the Record button gesture. Output only. A blocked sound device
// must never prevent the visible count or extend the recording window.
export function countdownTone() {
  let context: AudioContext;
  try {
    context = new AudioContext();
  } catch {
    return;
  }
  if (context.state === 'suspended') void context.resume().catch(() => undefined);
  let closed = false;
  return {
    play() {
      if (closed || context.state !== 'running') return;
      try {
        const tone = context.createOscillator();
        const volume = context.createGain();
        const start = context.currentTime;
        tone.frequency.value = 740;
        volume.gain.setValueAtTime(0, start);
        volume.gain.linearRampToValueAtTime(0.08, start + 0.008);
        volume.gain.linearRampToValueAtTime(0, start + 0.095);
        tone.connect(volume);
        volume.connect(context.destination);
        tone.start(start);
        tone.stop(start + 0.1);
      } catch {
        // Continue the visible countdown if the audio output changes.
      }
    },
    close() {
      if (closed) return;
      closed = true;
      void context.close().catch(() => undefined);
    },
  };
}
