import Big from 'big.js';

// Excel stores 15 significant decimal digits. Preserve more precise inputs as literal text.
export function excelDecimal(value?: string | null): string | number | null {
  if (value == null) return null;
  const scalar = Number(value);
  const precise = Big(value.trim().replace(/^\+/, ''));
  return Number.isFinite(scalar) &&
    (scalar === 0 || Math.abs(scalar) >= 2.2250738585072014e-308) &&
    precise.c.length <= 15 &&
    precise.eq(String(scalar))
    ? scalar
    : value;
}
