/**
 * Shared status and severity color tokens (UTEM brand + Astro UXDS).
 *
 * Badge recipe: 20% opacity bg, full color text, rounded px-2 py-0.5
 * text-xs font-semibold uppercase.
 *
 * Hex constants: Use STATUS_HEX when setting inline `style={}` props.
 * Tailwind maps: Use the named maps for className-based styling.
 */

// ─── Raw hex constants (for inline style props) ─────────────────────────────

export const STATUS_HEX = {
  error: '#FF3838',
  warning: '#FFB302',
  success: '#22C55E',
  info: '#2DCCFF',
  off: '#9EA7AD',
  sky: '#17AEEB',
  rivet: '#312E2E',
} as const;

// ─── Print job status (inline style hex + icon pairing done at call site) ───

export const PRINT_STATUS_HEX: Record<string, string> = {
  completed: STATUS_HEX.success,
  failed: STATUS_HEX.error,
  running: STATUS_HEX.warning,
  pending: STATUS_HEX.off,
  cancelled: STATUS_HEX.off,
};
