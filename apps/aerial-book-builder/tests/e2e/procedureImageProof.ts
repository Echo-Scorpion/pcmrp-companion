import { expect } from '@playwright/test';

export const cornerMarks = [
  [247, 34, 54],
  [30, 202, 64],
  [181, 9, 222],
  [41, 53, 242],
];

type Raster = { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D };
type Bounds = { x: number; y: number; right: number; bottom: number };

// Look for contiguous colored squares in the rendered sheet, not just embedded image objects.
// An image cropped at a page boundary or covered by another row can still be embedded correctly.
function corners({ data, width, height }: ImageData) {
  const boxes: Bounds[][] = cornerMarks.map(() => []);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const r = data[offset],
        g = data[offset + 1],
        b = data[offset + 2];
      if (Math.max(r, g, b) - Math.min(r, g, b) < 135) continue;
      const index = cornerMarks.findIndex(
        ([red, green, blue]) =>
          Math.abs(r - red) <= 10 && Math.abs(g - green) <= 10 && Math.abs(b - blue) <= 10,
      );
      if (index < 0) continue;
      const marks = boxes[index];
      const previous = marks.at(-1);
      if (!previous || previous.bottom < y - 1) {
        marks.push({ x, y, right: x, bottom: y });
      } else {
        previous.x = Math.min(previous.x, x);
        previous.right = Math.max(previous.right, x);
        previous.bottom = y;
      }
    }
  }
  const squares = boxes.map((row) =>
    row.filter((box) => box.right - box.x > 4 && box.bottom - box.y > 4),
  );
  const count = squares[0].length;
  for (const marks of squares) expect(marks).toHaveLength(count);
  for (let i = 0; i < count; i++) {
    const [tl, tr, br, bl] = squares.map((marks) => marks[i]);
    const w = tr.right - tl.x + 1;
    const h = bl.bottom - tl.y + 1;
    expect(w).toBeGreaterThan(360);
    expect(Math.abs(w - 3 * h)).toBeLessThan(10);
    for (const delta of [tl.x - bl.x, tl.y - tr.y, br.right - tr.right, bl.bottom - br.bottom])
      expect(Math.abs(delta)).toBeLessThan(3);
    for (const mark of [tl, tr, br, bl])
      for (const side of [mark.right - mark.x + 1, mark.bottom - mark.y + 1])
        expect(Math.abs(side - w / 20)).toBeLessThan(4);
  }
  return count;
}

export async function verifyPrintedPhotos(pdf: Buffer, expected: number) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: Uint8Array.from(pdf), useSystemFonts: true });
  let total = 0;
  try {
    const document = await task.promise;
    const factory = document.canvasFactory as {
      create(w: number, h: number): Raster;
      destroy(target: Raster): void;
    };
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const viewport = page.getViewport({ scale: 1 });
      const target = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
      try {
        const { canvas, context } = target;
        await page.render({ canvas, viewport }).promise;
        total += corners(context.getImageData(0, 0, canvas.width, canvas.height));
      } finally {
        factory.destroy(target);
      }
    }
  } finally {
    await task.destroy();
  }
  expect(total).toBe(expected);
}
