import { useState } from 'react';
import { Plus, Minus } from 'lucide-react';
import type {
  SopAccessReport,
  SopReadPolicy,
  SopSite,
  SopSiteInventory,
} from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { Choices } from '../procedureAccess/GroupEditor';
import { readerLabels } from '../procedureAccess/rules';
import { ReaderLimits } from './ReaderLimits';

type Editor = {
  data: SopAccessReport;
  policy: SopReadPolicy;
  change: (policy: SopReadPolicy) => void;
};

export function SiteInventory({ inventory }: { inventory?: SopSiteInventory | null }) {
  const t = useUiText();
  if (!inventory) return null;
  return (
    <div className="lean-stack tight">
      <div className="rule-totals">
        {inventory.sites.map((place) => (
          <section className="rule-info" key={place.name}>
            <strong>{place.name}</strong>
            <p>
              {place.instructions} {t('instructions ·')} {place.released} {t('with a release ·')}{' '}
              {place.pending} {t('latest versions awaiting release')}
            </p>
            {!!place.examples?.length && (
              <small>
                {t('Examples ·')} {place.examples.join(', ')}
              </small>
            )}
          </section>
        ))}
      </div>
      {!!inventory.central_only && (
        <p className="lean-caution">
          <strong>
            {t('Central only')} · {inventory.central_only}
          </strong>{' '}
          {t(
            'instructions have no matching site or have been moved between top-level folders. Only administrators can open them. Examples ·',
          )}{' '}
          {inventory.central_examples.join(', ')}
        </p>
      )}
      {!!(inventory.visitor_links || inventory.linked_passes) && (
        <p className="lean-caution">
          {t('Saving will retire')} {inventory.visitor_links} {t('visitor links and')}{' '}
          {inventory.linked_passes ?? 0}{' '}
          {t(
            'training station tickets for linked instructions. They stay retired if you remove sites later.',
          )}
        </p>
      )}
    </div>
  );
}

export function SiteEditor({ data, policy, change }: Editor) {
  const t = useUiText();
  const [index, select] = useState(0);
  const sites = policy.sites ?? [];
  const selected = sites[index];
  const readers = readerLabels(data.people);
  const leads = readerLabels(
    (data.reviewers ?? []).filter((person) => !data.site_admins?.includes(person.sid)),
  );
  const locations = [
    ...new Set(data.folders.map((folder) => folder.split('/')[0].trim()).filter(Boolean)),
  ];
  function update(next: Partial<SopSite>) {
    change({
      ...policy,
      sites: sites.map((site, i) => (i === index ? { ...site, ...next } : site)),
    });
  }
  return (
    <>
      <div className="lean-stack tight">
        <h3>{t('Site folders and access')}</h3>
        <p>
          {t(
            'Use one top-level folder per site. For example, North includes North / Inspection. Choose the people who work there. Add them to Procedures in Settings first.',
          )}
        </p>
        <p>
          {t(
            'Administrators can see every site. Local supervisors can manage only their sites. Reading groups can narrow access further. Visitor links and station passes cannot open site instructions.',
          )}
        </p>
      </div>
      <div className="rule-columns">
        <nav aria-label={t('Sites')}>
          {sites.map((site, i) => (
            <button type="button" key={i} aria-pressed={index === i} onClick={() => select(i)}>
              <span>{site.name.trim() || t('New site')}</span>
              <small>
                {site.members?.length ?? 0} {t('readers ·')} {site.supervisors?.length ?? 0}{' '}
                {t('supervisors')}
              </small>
            </button>
          ))}
          <button
            type="button"
            disabled={sites.length >= 24}
            onClick={() => {
              select(sites.length);
              change({ ...policy, sites: [...sites, { name: '' }] });
            }}
          >
            <Plus size={15} aria-hidden />
            {t('Add site')}
          </button>
        </nav>
        {!selected ? (
          <section className="lean-stack tight rule-start">
            <h4>{t('One shared library')}</h4>
            <p>
              {t(
                'Choose Add site to separate locations. Add all the sites you need before saving. Unmatched and unfiled instructions will stay with administrators.',
              )}
            </p>
          </section>
        ) : (
          <section className="lean-stack rule-editor" key={index} aria-label={t('Edit site')}>
            <div className="lean-toolbar">
              <label className="lean-grow">
                {t('Site name')}
                <input
                  list="site-top-folders"
                  value={selected.name}
                  maxLength={96}
                  placeholder={t('North')}
                  onChange={(event) => update({ name: event.target.value })}
                />
              </label>
              <datalist id="site-top-folders">
                {locations.map((value) => (
                  <option key={value} value={value} />
                ))}
              </datalist>
              <button
                type="button"
                onClick={() => {
                  select(Math.max(0, index - 1));
                  change({ ...policy, sites: sites.filter((_, i) => i !== index) });
                }}
              >
                <Minus size={15} aria-hidden />
                {t('Remove site')}
              </button>
            </div>
            <small>
              {t(
                'Use the exact folder name. Renaming a site changes access. It leaves the original folders and history in place.',
              )}
            </small>
            <div className="rule-grid">
              <Choices
                title={t('Site readers')}
                reader
                names={readers}
                choices={[...readers.keys()]}
                selected={selected.members ?? []}
                change={(members) =>
                  update({
                    members,
                    ...(selected.reader_tags && {
                      reader_tags: selected.reader_tags.filter((row) => members.includes(row.sid)),
                    }),
                  })
                }
              />
              <Choices
                title={t('Site supervisors')}
                reader
                names={leads}
                choices={[...leads.keys()]}
                selected={selected.supervisors ?? []}
                change={(supervisors) =>
                  update({
                    supervisors,
                    managers: selected.managers?.filter((id) => supervisors.includes(id)),
                  })
                }
              />
              <Choices
                title={t('Site tags')}
                choices={data.tags}
                selected={selected.tags ?? []}
                change={(tags) => update({ tags })}
              />
            </div>
            <small>
              {t(
                'Site tags are suggestions when writing a procedure. To limit who can read one, choose Reading groups and select this site.',
              )}
            </small>
            <ReaderLimits
              key={index}
              site={selected}
              readers={readers}
              change={(reader_tags) => update({ reader_tags })}
            />
            <details className="rule-info">
              <summary>
                {t('Delegate site management')} · {selected.managers?.length ?? 0}
              </summary>
              <p>
                {t(
                  'Choose site supervisors to manage local readers and tag suggestions. They cannot change roles, reading groups or approval rules.',
                )}
              </p>
              <p>
                {t(
                  'Eligible readers can be added or removed locally. Selecting them here grants no access. Other current readers stay under central control.',
                )}
              </p>
              <div className="rule-grid">
                <Choices
                  title={t('Site managers')}
                  reader
                  names={new Map([...leads].filter(([id]) => selected.supervisors?.includes(id)))}
                  choices={selected.supervisors ?? []}
                  selected={selected.managers ?? []}
                  change={(managers) => update({ managers })}
                />
                <Choices
                  title={t('Eligible site readers')}
                  reader
                  names={readers}
                  choices={[...readers.keys()]}
                  selected={selected.eligible_readers ?? []}
                  change={(eligible_readers) => update({ eligible_readers })}
                />
              </div>
            </details>
            {!selected.supervisors?.length && (
              <p className="rule-info">
                {t('Only administrators can manage this site until you select a supervisor.')}
              </p>
            )}
          </section>
        )}
      </div>
      {!!data.policy.sites?.length && !sites.length && (
        <p className="lean-caution">
          {t(
            'Removing the final site returns every folder to the shared library. Check your reading groups before saving.',
          )}
        </p>
      )}
      {data.site_inventory && (
        <>
          <h4>{t('Saved sites')}</h4>
          <SiteInventory inventory={data.site_inventory} />
        </>
      )}
    </>
  );
}
