/**
 * Auto-generates a visually distinct color by finding the largest gap
 * on the HSL hue wheel among existing colors.
 */
export function generateAutoColor(existingColors: string[]): string {
  function hexToHue(hex: string): number {
    const r = parseInt(hex.slice(1, 3), 16) / 255;
    const g = parseInt(hex.slice(3, 5), 16) / 255;
    const b = parseInt(hex.slice(5, 7), 16) / 255;
    const max = Math.max(r, g, b),
      min = Math.min(r, g, b);
    let h = 0;
    if (max !== min) {
      const d = max - min;
      switch (max) {
        case r:
          h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
          break;
        case g:
          h = ((b - r) / d + 2) / 6;
          break;
        case b:
          h = ((r - g) / d + 4) / 6;
          break;
      }
    }
    return h * 360;
  }

  function hslToHex(h: number, s: number, l: number): string {
    const hue2rgb = (p: number, q: number, t: number) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const r = Math.round(hue2rgb(p, q, h / 360 + 1 / 3) * 255);
    const g = Math.round(hue2rgb(p, q, h / 360) * 255);
    const b = Math.round(hue2rgb(p, q, h / 360 - 1 / 3) * 255);
    return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
  }

  if (existingColors.length === 0) return hslToHex(210, 0.7, 0.5);

  const hues = existingColors.map(hexToHue);
  hues.sort((a, b) => a - b);

  // Find largest gap on circular hue wheel
  let maxGap = 0;
  let gapStart = 0;
  for (let i = 0; i < hues.length - 1; i++) {
    const gap = hues[i + 1] - hues[i];
    if (gap > maxGap) {
      maxGap = gap;
      gapStart = hues[i];
    }
  }
  const wrapGap = 360 - hues[hues.length - 1] + hues[0];
  if (wrapGap > maxGap) {
    maxGap = wrapGap;
    gapStart = hues[hues.length - 1];
  }

  const newHue = (gapStart + maxGap / 2) % 360;
  return hslToHex(newHue, 0.7, 0.5);
}
