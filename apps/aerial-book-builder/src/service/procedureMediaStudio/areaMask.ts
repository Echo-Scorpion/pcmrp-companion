import type { Mark } from './render';
export type Mask = Mark & { tool: 'Redact' };
export function areaMask(
  width: number,
  height: number,
  edges: readonly string[],
): Mask | undefined {
  if (
    edges.length !== 4 ||
    ![width, height].every((x) => Number.isSafeInteger(x) && x > 0) ||
    !edges.every(
      (n) => n.trim() && Number.isFinite(Number(n)) && Number(n) >= 0 && Number(n) <= 100,
    )
  )
    return;
  const [left, top, right, bottom] = edges.map(Number);
  if (left >= right || top >= bottom) return;
  return {
    tool: 'Redact',
    text: '',
    start: { x: Math.floor((width * left) / 100), y: Math.floor((height * top) / 100) },
    end: { x: Math.ceil((width * right) / 100), y: Math.ceil((height * bottom) / 100) },
  };
}
