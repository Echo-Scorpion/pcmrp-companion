import { UiFailure } from '../interfaceLanguage/issue';

export class ScanProblem extends UiFailure {}

export async function readPixels({
  data,
  width,
  height,
}: Pick<ImageData, 'data' | 'width' | 'height'>) {
  const { default: jsQR } = await import('jsqr');
  return jsQR(data, width, height, { inversionAttempts: 'dontInvert' })?.data ?? null;
}

export function readFrame(source: ImageBitmap | HTMLVideoElement) {
  const video = 'videoWidth' in source;
  const { width, height } = video
    ? { width: source.videoWidth, height: source.videoHeight }
    : source;
  const scale = Math.min(1, (video ? 960 : 1600) / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new ScanProblem('This device cannot read photos. Type the printed code instead.');
  try {
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    return readPixels(ctx.getImageData(0, 0, canvas.width, canvas.height));
  } finally {
    canvas.width = 0;
  }
}

async function isPhoto(file: File) {
  if (file.size > 10_000_000) return false;
  const signature =
    file.type === 'image/png'
      ? [137, 80, 78, 71, 13, 10, 26, 10]
      : file.type === 'image/jpeg'
        ? [255, 216, 255]
        : null;
  if (!signature) return false;
  const bytes = new Uint8Array(await file.slice(0, signature.length).arrayBuffer());
  return signature.every((byte, index) => byte === bytes[index]);
}

export async function readPhoto(file: File, signal: AbortSignal) {
  if (!(await isPhoto(file))) throw new ScanProblem('Choose a PNG or JPEG up to 10 MB.');
  signal.throwIfAborted();
  const bitmap = await createImageBitmap(file);
  try {
    signal.throwIfAborted();
    return readFrame(bitmap);
  } finally {
    bitmap.close();
  }
}
