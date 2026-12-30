import { UiFailure } from '../interfaceLanguage/issue';
import type { Video } from './video';
export type Photo = { frame: HTMLCanvasElement; width: number; height: number } | Video;
export type Point = { x: number; y: number };
export type Tool = 'Arrow' | 'Highlight' | 'Label' | 'Redact' | 'Crop';
export type Mark = { tool: Tool; start: Point; end: Point; text: string };

export function canvasAt(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function context(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new UiFailure('This device could not prepare the image.');
  return ctx;
}

export async function openPhoto(file: File, signal: AbortSignal): Promise<Photo> {
  if (!['image/png', 'image/jpeg'].includes(file.type))
    throw new UiFailure('Choose a JPEG or PNG.');
  const image = await createImageBitmap(file);
  try {
    signal.throwIfAborted();
    const ratio = Math.min(1, 1600 / Math.max(image.width, image.height));
    const width = Math.max(1, Math.round(image.width * ratio));
    const height = Math.max(1, Math.round(image.height * ratio));
    const frame = canvasAt(width, height);
    const ctx = context(frame);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, 0, 0, width, height);
    return { frame, width, height };
  } finally {
    image.close();
  }
}

function bounds({ start, end }: Mark) {
  const x = Math.floor(Math.min(start.x, end.x));
  const y = Math.floor(Math.min(start.y, end.y));
  return {
    x,
    y,
    width: Math.ceil(Math.max(start.x, end.x)) - x,
    height: Math.ceil(Math.max(start.y, end.y)) - y,
  };
}

// Store edits in the original coordinate space so later crops never move a mask.
export function viewport(photo: Photo, marks: Mark[]) {
  for (let i = marks.length - 1; i >= 0; i--) if (marks[i].tool === 'Crop') return bounds(marks[i]);
  return { x: 0, y: 0, width: photo.width, height: photo.height };
}

function paint(ctx: CanvasRenderingContext2D, mark: Mark, area: ReturnType<typeof viewport>) {
  const { start, end, tool, text } = mark;
  const { x, y, width, height } = bounds(mark);
  const weight = Math.max(3, Math.max(area.width, area.height) / 155);
  ctx.lineWidth = weight;
  switch (tool) {
    case 'Redact':
      ctx.fillStyle = '#000';
      ctx.fillRect(x, y, width, height);
      break;
    case 'Highlight':
      ctx.fillStyle = '#ffdf005e';
      ctx.fillRect(x, y, width, height);
      ctx.strokeStyle = '#ffcc00';
      ctx.strokeRect(x, y, width, height);
      break;
    case 'Label': {
      const font = Math.min(Math.round(weight * 4.5), area.height * 0.65);
      ctx.font = 'bold ' + font + 'px Segoe UI, sans-serif';
      const pad = Math.min(weight * 1.5, area.width / 5, area.height / 6);
      const length = Math.min(area.width, ctx.measureText(text).width + 2 * pad);
      const left = Math.min(start.x, area.x + area.width - length);
      const top = Math.min(start.y, area.y + area.height - font - 2 * pad);
      ctx.fillStyle = '#122238';
      ctx.fillRect(left, top, length, font + 2 * pad);
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, left + pad, top + pad + font / 2, length - 2 * pad);
      break;
    }
    case 'Arrow': {
      const angle = Math.atan2(end.y - start.y, end.x - start.x);
      const head = Math.min(weight * 5, Math.hypot(end.y - start.y, end.x - start.x) * 0.55);
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      for (const direction of [-1, 1]) {
        const a = angle + (direction * Math.PI) / 6;
        ctx.moveTo(end.x, end.y);
        ctx.lineTo(end.x - head * Math.cos(a), end.y - head * Math.sin(a));
      }
      ctx.lineCap = 'round';
      ctx.lineWidth = weight * 1.8;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
      ctx.lineWidth = weight;
      ctx.strokeStyle = '#cb1b16';
      ctx.stroke();
      break;
    }
    case 'Crop':
      // Only the in-progress gesture has an outline. The next render changes the viewport.
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = '#fff';
      ctx.strokeRect(x, y, width, height);
  }
}

export function draw(canvas: HTMLCanvasElement, photo: Photo, marks: Mark[], draft?: Mark) {
  const box = viewport(photo, marks);
  if (canvas.width !== box.width) canvas.width = box.width;
  if (canvas.height !== box.height) canvas.height = box.height;
  const ctx = context(canvas);
  ctx.save();
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, box.width, box.height);
  ctx.translate(-box.x, -box.y);
  ctx.drawImage(photo.frame, 0, 0, photo.width, photo.height);
  // Keep earlier labels fixed. Fit a new label to the crop in effect when it was placed.
  let area = viewport(photo, []);
  for (const mark of marks) {
    if (mark.tool === 'Crop') area = bounds(mark);
    else paint(ctx, mark, area);
  }
  if (draft) paint(ctx, draft, area);
  ctx.restore();
}

export async function imageFile(photo: Photo, marks: Mark[], signal: AbortSignal) {
  const flat = canvasAt(photo.width, photo.height);
  draw(flat, photo, marks);
  // Resize the flattened, masked pixels only. Never hand the original to the caller.
  for (const scale of [1, 0.8, 0.6, 0.45, 0.3, 0.2]) {
    const canvas =
      scale === 1
        ? flat
        : canvasAt(
            Math.max(1, Math.round(flat.width * scale)),
            Math.max(1, Math.round(flat.height * scale)),
          );
    if (canvas !== flat) context(canvas).drawImage(flat, 0, 0, canvas.width, canvas.height);
    for (const quality of scale === 1 ? [0, 0.9, 0.7, 0.55] : [0.85, 0.65, 0.5]) {
      const type = quality ? 'image/jpeg' : 'image/png';
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, type, quality),
      );
      signal.throwIfAborted();
      if (blob && blob.size > 0 && blob.size <= 120_000 && blob.type === type)
        return new File([blob], quality ? 'procedure.jpg' : 'procedure.png', { type });
    }
  }
  throw new UiFailure('Crop the image to reduce its size, then try again.');
}
