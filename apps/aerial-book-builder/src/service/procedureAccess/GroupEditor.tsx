import { useTagSettings } from '../sharedTags/useTagSettings';
import { formatUi } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import { Check, Minus, Plus } from 'lucide-react';
import type { SopAccessReport, SopReadGroup, SopSite } from '../generated/types.gen';
import { SiteScope } from '../procedureSites/SiteScope';
import { siteRoot } from '../procedureSites/site';
import { addEligibleReaders, labelsFor, readerLabels } from './rules';

function toggle(list: string[], value: string) {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

export function Choices({
  title,
  choices,
  selected,
  change,
  names,
  folder = false,
  reader = false,
  kanban = false,
}: {
  title: string;
  choices: string[];
  selected: string[];
  change: (selected: string[]) => void;
  names?: Map<string, string>;
  folder?: boolean;
  reader?: boolean;
  kanban?: boolean;
}) {
  const t = useUiText();
  const [search, filter] = useState('');
  const company = useTagSettings();
  const settings = !reader && !folder ? company : undefined;
  const available = settings
    ? labelsFor(settings.allow_new ? choices : [], settings.choices)
    : choices;
  const candidates = reader
    ? [...new Set([...choices, ...selected])]
    : labelsFor(available, selected, folder);
  const label = (value: string) => names?.get(value) ?? value;
  const find = search.trim().toLowerCase();
  const visible = candidates.filter((value) => !find || label(value).toLowerCase().includes(find));
  const adding =
    settings?.allow_new !== false &&
    !reader &&
    !!find &&
    search.trim().length <= 96 &&
    (!folder || find.split('/').some((part) => part.trim().length > 0)) &&
    labelsFor(candidates, [search.trim()], folder).length > candidates.length;
  return (
    <div className="rule-choices lean-stack tight">
      <label>
        <span>
          {title}{' '}
          <small>
            {selected.length} {t('selected')}
          </small>
        </span>
        <input
          type="search"
          aria-label={t('Search') + ' ' + title.toLowerCase()}
          placeholder={t('Find') + ' ' + title.toLowerCase()}
          value={search}
          onChange={(event) => filter(event.target.value)}
        />
      </label>
      <div role="group" aria-label={title} className="rule-values">
        {visible.map((value) => (
          <label key={value} className="lean-check">
            <input
              type="checkbox"
              checked={selected.includes(value)}
              onChange={() => change(toggle(selected, value))}
            />
            <span>
              {label(value)}{' '}
              {reader && !names?.has(value) && <strong> {t('· Unavailable')}</strong>}
            </span>
          </label>
        ))}
        {!visible.length && (
          <span>
            {find
              ? t('No matches')
              : reader
                ? kanban
                  ? t('No Kanban readers are available.')
                  : t('No other readers have Procedures yet.')
                : formatUi(t('No approved {title} yet.'), { title: title.toLowerCase() })}
          </span>
        )}
      </div>
      {adding && (
        <button
          className="rule-typed"
          type="button"
          onClick={() => {
            change([...selected, search.trim()]);
            filter('');
          }}
        >
          <Plus size={14} aria-hidden="true" /> {t('Use')} {folder ? t('folder') : t('tag')} “
          {search.trim()}”
        </button>
      )}
    </div>
  );
}

type Props = {
  sites?: SopSite[];
  group: SopReadGroup;
  update: (value: SopReadGroup) => void;
  data: SopAccessReport;
  remove: () => void;
};
export function GroupEditor({ group, update, data, remove, sites }: Props) {
  const t = useUiText();
  const site = group.site
    ? sites?.find((value) => siteRoot(value.name) === siteRoot(group.site))
    : undefined;
  const names = readerLabels(
    group.site ? data.people.filter((person) => site?.members?.includes(person.sid)) : data.people,
  );
  const people = [...names.keys()].sort((a, b) => names.get(a)!.localeCompare(names.get(b)!));
  const cards = readerLabels(data.kanban_people ?? []);
  const cardReaders = [...cards.keys()].sort((a, b) => cards.get(a)!.localeCompare(cards.get(b)!));
  const copied = addEligibleReaders(group, data.kanban_people ?? []);
  const newCount = copied.length - (group.kanban_members?.length ?? 0);
  const unavailable = !!group.kanban && !data.kanban_people;
  return (
    <section className="lean-stack rule-editor" aria-label={t('Edit reading group')}>
      <div className="lean-toolbar">
        <label className="lean-grow">
          {t('Group name')}
          <input
            maxLength={96}
            placeholder={t('Example: Cutting team')}
            value={group.name}
            onChange={(event) => update({ ...group, name: event.target.value })}
          />
        </label>
        <button type="button" onClick={remove} disabled={unavailable}>
          <Minus size={15} aria-hidden="true" /> {t('Remove group')}
        </button>
      </div>
      <p>{t('Choose any folder or tag to protect. A folder includes everything inside it.')}</p>
      <SiteScope
        sites={sites}
        value={group.site}
        disabled={!!group.kanban}
        change={(site) => update({ ...group, site })}
      />
      {sites?.length && group.kanban ? (
        <small>{t('Shared Kanban tags apply across all sites.')}</small>
      ) : null}
      {(data.kanban_people || group.kanban) && (
        <label className="lean-check">
          <input
            type="checkbox"
            checked={!!group.kanban}
            disabled={unavailable || !!group.site}
            onChange={(event) =>
              update({ ...group, kanban: event.target.checked, kanban_members: [] })
            }
          />
          {t('Use this group’s tags on Kanban cards too')}
        </label>
      )}
      {unavailable && (
        <p className="lean-caution">
          {t('Enable Kanban to change these shared tags or Kanban readers.')}
        </p>
      )}
      <div className="rule-grid">
        <Choices
          title={t('Folders')}
          choices={
            site
              ? data.folders.filter((folder) => siteRoot(folder) === siteRoot(site.name))
              : data.folders
          }
          selected={group.folders ?? []}
          change={(folders) => update({ ...group, folders })}
          folder
        />
        {unavailable ? (
          <p>
            {t('Shared tags ·')} {group.tags?.join(', ')}
          </p>
        ) : (
          <Choices
            title={t('Tags')}
            choices={group.kanban ? labelsFor(data.tags, data.kanban_tags ?? []) : data.tags}
            selected={group.tags ?? []}
            change={(tags) => update({ ...group, tags })}
          />
        )}
        <Choices
          title={t('Readers')}
          choices={people}
          selected={group.members ?? []}
          change={(members) => update({ ...group, members })}
          names={names}
          reader
        />
      </div>
      <p className={group.members?.length ? 'rule-info' : 'lean-caution'}>
        {group.members?.length ? (
          <>
            <Check size={15} aria-hidden="true" /> {group.members.length}{' '}
            {group.members.length === 1 ? t('reader') : t('readers')}{' '}
            {t(
              'selected for Procedures. Anyone in several protected areas needs access to each one.',
            )}
          </>
        ) : (
          t('No readers selected. Only Procedures supervisors and administrators can read matches.')
        )}
      </p>
      {group.kanban && !unavailable && (
        <section className="lean-stack tight" aria-label={t('Shared Kanban tags')}>
          <h4>{t('Who can see matching Kanban cards?')}</h4>
          <p>
            {t(
              'Only the tags above carry over. Folders stay in Procedures. Choose Kanban readers separately or add the selected procedure readers who already have Kanban.',
            )}
          </p>
          <div className="lean-actions">
            <button
              type="button"
              disabled={!newCount || copied.length > 500}
              onClick={() => update({ ...group, kanban_members: copied })}
            >
              {t('Add eligible procedure readers (')}
              {newCount})
            </button>
            <small>{t('Later reader changes stay separate.')}</small>
          </div>
          <Choices
            title={t('Kanban readers')}
            choices={cardReaders}
            selected={group.kanban_members ?? []}
            change={(kanban_members) => update({ ...group, kanban_members })}
            names={cards}
            kanban
            reader
          />
          {!group.kanban_members?.length && (
            <p className="lean-caution">
              {t(
                'No Kanban readers selected. Only Kanban supervisors and administrators will see these cards.',
              )}
            </p>
          )}
          <small>
            {t(
              'Every matching restriction applies, including supervisor-only tags. This does not grant Purchasing, Procedures or Kanban access.',
            )}
          </small>
        </section>
      )}
    </section>
  );
}
