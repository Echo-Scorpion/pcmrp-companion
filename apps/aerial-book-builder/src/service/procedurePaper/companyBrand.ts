import { counter } from '../../lib/remoteProtocol';
import type { ProcedureContent, SopBrand, SopBrandPolicy } from '../generated/types.gen';
import { UiFailure } from '../interfaceLanguage/issue';
import { leanLabel } from '../leanValues';

type Policy = Pick<SopBrandPolicy, 'available' | 'revision' | 'brand'>;
export function normalizedBrand(brand: SopBrand | null): SopBrand | null {
  if (brand === null) return null;
  const name = brand.name?.trim();
  return {
    ...(name ? { name } : {}),
    ...(brand.logo
      ? { logo: { mime: brand.logo.mime, data: brand.logo.data, alt: brand.logo.alt.trim() } }
      : {}),
  };
}

export function sameBrand(a: SopBrand | null, b: SopBrand | null) {
  return JSON.stringify(normalizedBrand(a)) === JSON.stringify(normalizedBrand(b));
}

export function checkedPolicy(value: unknown): Policy {
  const invalid = 'Check the company mark with an administrator before continuing.';
  if (!value || typeof value !== 'object') throw new UiFailure(invalid);
  const { available, revision, brand } = value as Policy;
  if (
    typeof available !== 'boolean' ||
    !counter(revision, true) ||
    (!available && revision !== '0') ||
    (revision === '0' && brand !== null)
  )
    throw new UiFailure(invalid);
  if (brand !== null) {
    if (
      !brand ||
      typeof brand !== 'object' ||
      Array.isArray(brand) ||
      Object.keys(brand).some((k) => !['name', 'logo'].includes(k))
    )
      throw new UiFailure(invalid);
    if (brand.name != null && (typeof brand.name !== 'string' || !leanLabel(brand.name, 48)))
      throw new UiFailure(invalid);
    const logo = brand.logo;
    if (
      logo != null &&
      (!['image/png', 'image/jpeg'].includes(logo.mime) ||
        typeof logo.alt !== 'string' ||
        !leanLabel(logo.alt) ||
        typeof logo.data !== 'string' ||
        !logo.data.length ||
        logo.data.length > 160000 ||
        logo.data.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(logo.data))
    )
      throw new UiFailure(invalid);
  }
  return { available, revision, brand: normalizedBrand(brand) };
}

export function applyBrand(content: ProcedureContent, brand: SopBrand | null): ProcedureContent {
  if (sameBrand(content.paper?.brand ?? null, brand)) return content;
  return { ...content, paper: { ...content.paper, brand: normalizedBrand(brand) } };
}
