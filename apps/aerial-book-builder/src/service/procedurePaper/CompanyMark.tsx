import { useState, type ReactNode } from 'react';
import type { SopBrand } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData, useLeanTask } from '../leanHooks';
import { LeanHeading, LeanImage, LeanLoading, LeanProblem } from '../LeanShared';
import { leanLabel } from '../leanValues';
import { useSessionWork } from '../sessionWork';
import { checkedPolicy, normalizedBrand, sameBrand } from './companyBrand';
import { BrandSettings } from './PrintSettings';

type Mark = SopBrand | null;
type Props = { owner: LeanOwner; close: () => void };
async function current(owner: LeanOwner, _body: object, signal: AbortSignal) {
  return checkedPolicy(await lean.sopBrand(owner, {}, signal));
}

export function MarkPreview({ brand }: { brand: Mark }) {
  const t = useUiText();
  return (
    <div className="lean-line">
      <strong>{t('Company mark')}</strong>
      {!brand ? (
        t('UTEM badge')
      ) : !brand.logo && !brand.name ? (
        t('No company mark')
      ) : (
        <>
          {brand.logo && <LeanImage photo={brand.logo} />}
          <bdi>{brand.name}</bdi>
        </>
      )}
    </div>
  );
}

// Resolve a default once before initializing a new draft. A later refresh
// must never overwrite work in progress, including a restored local draft.
export function BrandStart({
  owner,
  close,
  children,
}: Props & { children: (brand: Mark) => ReactNode }) {
  const t = useUiText();
  const view = useLeanData(owner, current, {});
  const [fallback, choose] = useState(false);
  if (view.data || fallback) return children(view.data?.brand ?? null);
  return (
    <>
      <LeanHeading title={t('Company mark')} back={close} />
      <LeanLoading {...view} />
      {view.error && owner.valid() && (
        <button type="button" onClick={() => choose(true)}>
          {t('Continue with the installed badge')}
        </button>
      )}
    </>
  );
}

export function ApplyCompanyMark({
  owner,
  brand,
  apply,
}: {
  owner: LeanOwner;
  brand: Mark;
  apply: (mark: Mark) => void;
}) {
  const t = useUiText();
  const [open, toggle] = useState(false);
  const view = useLeanData(owner, current, {}, open);
  if (!open)
    return (
      <button
        type="button"
        onClick={() => {
          view.reload();
          toggle(true);
        }}
      >
        {t('Check the current company mark')}
      </button>
    );
  const policy = view.data;
  return (
    <div className="lean-panel lean-stack tight">
      {!policy ? (
        <LeanLoading {...view} />
      ) : !policy.available ? (
        <p>{t('This service has no shared company mark.')}</p>
      ) : (
        <>
          <MarkPreview brand={policy.brand} />
          {sameBrand(brand, policy.brand) ? (
            <p>{t('This draft already uses the current company mark.')}</p>
          ) : (
            <button
              type="button"
              onClick={() => {
                apply(policy.brand);
                toggle(false);
              }}
            >
              {t('Apply to this draft')}
            </button>
          )}
          <button type="button" onClick={view.reload}>
            {t('Refresh company mark')}
          </button>
        </>
      )}
      <button type="button" onClick={() => toggle(false)}>
        {t('Close')}
      </button>
    </div>
  );
}

type Policy = ReturnType<typeof checkedPolicy>;
function Configure({
  owner,
  policy,
  saved,
  reload,
}: {
  owner: LeanOwner;
  policy: Policy;
  saved: () => void;
  reload: () => void;
}) {
  const t = useUiText();
  const task = useLeanTask();
  const [brand, set] = useState(policy.brand);
  const [note, explain] = useState('');
  const [reading, read] = useState(false);
  const [checked, check] = useState(false);
  const dirty = !sameBrand(brand, policy.brand);
  const busy = reading || task.busy;
  const valid =
    dirty &&
    checked &&
    note.trim() &&
    note.length <= 1200 &&
    (!brand?.name || leanLabel(brand.name, 48)) &&
    (!brand?.logo || leanLabel(brand.logo.alt));
  useSessionWork('procedures', busy ? 'pending' : dirty || note ? 'draft' : null);
  function save() {
    if (!valid || busy || !owner.manageProcedures || !owner.valid()) return;
    void task.run(async (signal) => {
      const latest = await current(owner, {}, signal);
      if (
        !latest.available ||
        latest.revision !== policy.revision ||
        !sameBrand(latest.brand, policy.brand)
      )
        throw new UiFailure('The company mark has changed. Refresh before saving.');
      return lean.sopSetBrand(
        owner,
        { expected_revision: latest.revision, brand: normalizedBrand(brand), note: note.trim() },
        signal,
      );
    }, saved);
  }
  return (
    <fieldset className="lean-stack" disabled={busy}>
      <legend>{t('Choose the company default')}</legend>
      <p>
        {t(
          'Changing the default affects new drafts and manual imports. Approved revisions and work already in progress keep their own mark.',
        )}
      </p>
      <BrandSettings
        paper={{ brand }}
        reading={read}
        update={(patch) => {
          set(patch.brand ?? null);
          check(false);
        }}
      />
      <MarkPreview brand={brand} />
      <label>
        {t('Reason for change')}
        <textarea
          maxLength={1200}
          value={note}
          onChange={(e) => {
            explain(e.target.value);
            check(false);
          }}
        />
      </label>
      <label className="lean-check">
        <input
          type="checkbox"
          checked={checked}
          disabled={!dirty}
          onChange={(e) => check(e.target.checked)}
        />
        {t('Use this company mark for new drafts')}
      </label>
      <LeanProblem message={task.error} />
      <div className="lean-actions">
        <button type="button" className="lean-primary" onClick={save} disabled={!valid}>
          {t('Save company mark')}
        </button>
        <button type="button" onClick={reload}>
          {dirty || note ? t('Discard edits and refresh') : t('Refresh company mark')}
        </button>
      </div>
    </fieldset>
  );
}

export function CompanyMark({ owner, close }: Props) {
  const t = useUiText();
  const canEdit = !!owner.manageProcedures && owner.supervise;
  const view = useLeanData(owner, current, {}, canEdit);
  const [confirmed, confirm] = useState(false);
  if (!canEdit) return null;
  return (
    <>
      <LeanHeading title={t('Company mark for new procedures')} back={close} />
      <section className="lean-body lean-stack">
        {confirmed && (
          <p role="status" className="lean-confirm">
            {t('Company mark saved for new drafts.')}
          </p>
        )}
        {!view.data ? (
          <LeanLoading {...view} />
        ) : !view.data.available ? (
          <p>{t('This service has no shared company mark.')}</p>
        ) : (
          <Configure
            owner={owner}
            policy={view.data}
            saved={() => {
              confirm(true);
              view.reload();
            }}
            reload={() => {
              confirm(false);
              view.reload();
            }}
          />
        )}
      </section>
    </>
  );
}
