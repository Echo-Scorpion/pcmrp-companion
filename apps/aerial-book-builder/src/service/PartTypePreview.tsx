import { useId, useState } from 'react';
import type { InventoryRow } from './generated/types.gen';
import { validIndividualPart } from './individualIdentity';
import {
  previewPartType,
  type PreviewPermissions,
  type PreviewRule,
  type RuleSample,
} from './partTypeRules';
import { shortageDestinationLabels } from './shortageRouting';

const production = {
  viewPurchasing: false,
  preparePurchases: false,
  editBom: false,
  manageTypes: false,
};
const profiles = {
  reader: production,
  buyer: { ...production, viewPurchasing: true, preparePurchases: true },
};
const sourceLabels = { make: 'Make in-house', buy: 'Buy from supplier', review: 'Review sourcing' };

export function PartTypePreview({
  rule,
  rows,
  access,
}: {
  rule: PreviewRule;
  rows: InventoryRow[];
  access: PreviewPermissions;
}) {
  const options = useId();
  const [part, setPart] = useState('');
  const [profile, setProfile] = useState<'reader' | 'buyer' | 'current'>('reader');
  const [shape, setShape] = useState<RuleSample['structure']>();
  const number = part.trim().toUpperCase();
  const row = rows.find((item) => item.partno.trim().toUpperCase() === number);
  const structure = shape ?? (row?.replenishment_basis?.part_assy === 'A' ? 'assembly' : 'part');
  const supplyReview = row?.purchase_sizing?.status === 'review_supply';
  const sample = {
    number,
    structure,
    lead: row?.lead_days,
    leadSource: row?.lead_source,
    supplyReview,
  };
  const preview = previewPartType(rule, sample, profile === 'current' ? access : profiles[profile]);
  const days = rule.default_lead_time_days ?? 0;
  const validDays = Number.isInteger(days) && days >= 0 && days <= 3650;
  return (
    <details className="settings-rule-preview">
      <summary>Try this rule on a sample part</summary>
      <section aria-label="Part type preview">
        <p>
          Assume one net shortage and this type assigned to the sample. Choose a part from the
          current list or enter an example. No change is saved.
        </p>
        <div className="settings-form-fields">
          <label>
            Sample part number
            <input
              list={options}
              value={part}
              autoComplete="off"
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.preventDefault();
              }}
              onChange={(event) => {
                setPart(event.target.value);
                setShape(undefined);
              }}
            />
            <datalist id={options}>
              {rows.map((item) => (
                <option key={item.partno} value={item.partno} />
              ))}
            </datalist>
          </label>
          <label>
            Sample structure
            <select
              value={structure}
              onChange={(event) => setShape(event.target.value as RuleSample['structure'])}
            >
              <option value="part">Part without a BOM</option>
              <option value="part-bom">Part with a BOM</option>
              <option value="assembly">Assembly</option>
            </select>
          </label>
          <label>
            Preview permissions
            <select
              value={profile}
              onChange={(event) => setProfile(event.target.value as typeof profile)}
            >
              <option value="reader">Production reader</option>
              <option value="buyer">Buyer who can prepare quotes</option>
              <option value="current">My access</option>
            </select>
          </label>
        </div>
        {!preview.typeName.trim() ? (
          <p>Enter a part type name to see the preview.</p>
        ) : !validIndividualPart(number) ? (
          <p>Enter a sample part number, up to 256 characters.</p>
        ) : !validDays ? (
          <p>Enter valid default lead days.</p>
        ) : (
          <div aria-live="polite">
            <strong>
              {number} · {preview.typeName}
            </strong>
            <p>
              {row ? 'Current inventory sample' : 'Example only'} · Check the sample structure
              before relying on these results.
            </p>
            <dl>
              <dt>Sourcing</dt>
              <dd>
                {sourceLabels[preview.source]} · {preview.lead}{' '}
                {preview.lead === 1 ? 'day' : 'days'}
                {preview.retainedLead
                  ? ' (existing part lead retained)'
                  : days > 0
                    ? ' (type default)'
                    : ' (global default)'}
              </dd>
              <dt>Book Builder</dt>
              <dd>
                {preview.book ? 'Eligible for a Book work order' : 'No Book work order'} ·{' '}
                {preview.shipout ? 'Shipout enabled' : 'Shipout type flag off'}
              </dd>
              <dt>Production Reports</dt>
              <dd>
                {preview.report ? 'Shown in production orders' : 'Hidden from production orders'}
              </dd>
              <dt>Purchasing MRP</dt>
              <dd>{preview.mrp ? 'Shown' : 'Hidden'}</dd>
              <dt>Shortages</dt>
              <dd>
                {preview.destination
                  ? 'Shown · ' + shortageDestinationLabels[preview.destination]
                  : 'Hidden'}
              </dd>
              <dt>Resulting action</dt>
              <dd
                role={preview.blocked ? 'alert' : undefined}
                className={preview.blocked ? 'text-warning' : undefined}
              >
                {preview.action}
              </dd>
            </dl>
            {supplyReview && (
              <p>The current part needs a supply review. Automatic routing opens Inventory.</p>
            )}
            <p>
              Actual packets and rows depend on demand, component structure, supply review and
              selected sections. Existing reviews stay unchanged.
            </p>
          </div>
        )}
      </section>
    </details>
  );
}
