import { edge } from './personal';

function bounded(w: number, h: number) {
  if (!w || !h || Math.max(w, h) > 16384 || w * h > 25_000_000) throw Error();
  return [w, h];
}

// Check signatures, lengths and declared pixel area before allocating a bitmap.
// The browser decoder still has to decode the image and confirm its dimensions.
export function imageBounds(mime: string, data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (
    mime === 'image/png' &&
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(8) === 13 &&
    view.getUint32(12) === 0x49484452
  )
    return bounded(view.getUint32(16), view.getUint32(20));
  if (mime === 'image/jpeg' && view.getUint16(0) === 0xffd8) {
    let at = 2;
    while (at < data.length) {
      if (data[at++] !== 0xff) throw Error();
      while (data[at] === 0xff) at++;
      const tag = data[at++];
      if (tag === 0xda || tag === 0xd9) break;
      const size = view.getUint16(at);
      if (size < 2 || at + size > data.length) throw Error();
      if (tag === 0xc0 || tag === 0xc1 || tag === 0xc2) {
        if (size < 8) throw Error();
        return bounded(view.getUint16(at + 5), view.getUint16(at + 3));
      }
      at += size;
    }
  }
  throw Error();
}

export async function choosePhoto(file: File, signal: AbortSignal) {
  if (!file.size || file.size > 10_000_000 || !['image/jpeg', 'image/png'].includes(file.type))
    throw Error();
  const [width, height] = imageBounds(file.type, new Uint8Array(await file.arrayBuffer()));
  signal.throwIfAborted();
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    signal.throwIfAborted();
    if (width * height !== bitmap.width * bitmap.height) throw Error();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = edge;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw Error();
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, edge, edge);
    ctx.imageSmoothingQuality = 'high';
    const scale = edge / Math.max(bitmap.width, bitmap.height);
    const w = bitmap.width * scale,
      h = bitmap.height * scale;
    ctx.drawImage(bitmap, (edge - w) / 2, (edge - h) / 2, w, h);
    const { data } = ctx.getImageData(0, 0, edge, edge);
    let raw = '';
    for (let i = 0; i < data.length; i += 4)
      raw += String.fromCharCode(data[i], data[i + 1], data[i + 2]);
    return btoa(raw);
  } finally {
    bitmap.close();
  }
}

export function paintPhoto(canvas: HTMLCanvasElement, picture: string) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const pixels = atob(picture);
  const image = ctx.createImageData(edge, edge);
  for (let i = 0, p = 0; i < image.data.length; i += 4) {
    image.data[i] = pixels.charCodeAt(p++);
    image.data[i + 1] = pixels.charCodeAt(p++);
    image.data[i + 2] = pixels.charCodeAt(p++);
    image.data[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
}
