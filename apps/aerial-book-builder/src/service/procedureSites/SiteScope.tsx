import type { SopSite } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { siteRoot } from './site';

export function SiteScope({
  sites,
  value,
  change,
  disabled,
}: {
  sites?: SopSite[];
  value?: string | null;
  change: (site: string | null) => void;
  disabled?: boolean;
}) {
  const t = useUiText();
  if (!sites?.length && !value) return null;
  const stale = value && !sites?.some((site) => siteRoot(site.name) === siteRoot(value));
  return (
    <label>
      {t('Site')}
      <select
        disabled={disabled}
        value={value ?? ''}
        onChange={(e) => change(e.target.value || null)}
      >
        <option value="">{t('All sites')}</option>
        {stale && (
          <option value={value}>
            {t('Unavailable ·')} {value}
          </option>
        )}
        {sites?.map((site, i) => (
          <option key={i} value={site.name.trim()} disabled={!site.name.trim()}>
            {site.name.trim() || t('Unnamed site')}
          </option>
        ))}
      </select>
    </label>
  );
}
