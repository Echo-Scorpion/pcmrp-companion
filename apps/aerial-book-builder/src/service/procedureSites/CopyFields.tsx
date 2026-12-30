import type { ProcedureSummary } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData } from '../leanHooks';
import { LeanLoading } from '../LeanShared';
import { readerLabels } from '../procedureAccess/rules';
import { copyLocations } from './site';
import type { CopyInput } from './groupCopy';

type Props = {
  owner: LeanOwner;
  sites: string[];
  rows: ProcedureSummary[];
  input: CopyInput;
  patch: (values: Partial<CopyInput>) => void;
};

export default function CopyFields({ owner, sites, rows, input, patch }: Props) {
  const t = useUiText();
  const destinations = sites.filter((site) =>
    rows.some((row) => copyLocations(row.folder, sites).includes(site)),
  );
  const show = destinations.includes(input.site);
  const roster = useLeanData(
    owner,
    lean.sopReviewers,
    { scope: { folder: input.site } },
    show && owner.supervise,
  );
  const people = readerLabels(
    roster.data?.sites?.includes(input.site)
      ? roster.data.people.filter((person) => person.sid !== owner.context.actor_sid)
      : [],
  );
  return (
    <>
      <div className="lean-fields">
        <label>
          {t('Destination site')}
          <select
            value={input.site}
            onChange={(e) => patch({ site: e.target.value, fallback: [] })}
          >
            <option value="">{t('Choose a site')}</option>
            {destinations.map((site) => (
              <option key={site} value={site}>
                {site}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('Subfolder (optional)')}
          <input
            maxLength={96}
            placeholder={t('Inspection / Line 1')}
            value={input.subfolder}
            onChange={(e) => patch({ subfolder: e.target.value })}
          />
        </label>
        <label>
          {t('New ID prefix')}
          <input
            value={input.prefix}
            maxLength={30}
            placeholder="S-"
            onChange={(e) => patch({ prefix: e.target.value.toUpperCase() })}
          />
        </label>
        <label>
          {t('Approval required')}
          <select
            value={input.two ? '2' : 'same'}
            onChange={(e) => patch({ two: e.target.value === '2' })}
          >
            <option value="same">{t('Keep each signature count')}</option>
            <option value="2">{t('Two independent signatures')}</option>
          </select>
        </label>
      </div>
      <small>
        {t(
          'Prefix the original IDs or enter individual IDs below. Clear an override to use the prefix. Each ID can have up to 31 characters.',
        )}
      </small>
      {show && (
        <>
          <strong>{t('Reviewers at the destination')}</strong>
          <small>
            {t(
              'Required reviewers and alternate groups take priority. Choose who fills any remaining signature slots, in order.',
            )}
          </small>
          {!roster.data ? (
            <LeanLoading {...roster} />
          ) : (
            <div className="lean-fields">
              {[0, 1].map((index) => (
                <label key={index}>
                  {t('Reviewer')} {index + 1}
                  <select
                    value={input.fallback[index] ?? ''}
                    onChange={(e) => {
                      const fallback = [...input.fallback];
                      fallback[index] = e.target.value;
                      patch({ fallback });
                    }}
                  >
                    <option value="">{t('Use required reviewers only')}</option>
                    {[...people].map(([sid, name]) => (
                      <option key={sid} value={sid} disabled={input.fallback[1 - index] === sid}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}
