import type { UiText } from '../interfaceLanguage';
import { formatUi } from '../interfaceLanguage/issue';
import { useContext, useState } from 'react';
import { sameContext } from '../../lib/remoteProtocol';
import type { ProcedureContent, ProcedureSummary, ServiceContext } from '../generated/types.gen';
import { GuideModeContext, type GuideMode } from '../guides/guideMode';
import type { LeanOwner } from '../leanClient';
import { draftKey, LeanDraftContext, useLeanDraft } from '../leanDrafts';
import { hasRunEntries, type ProcedureRun } from '../procedureRun';
import { languageCode, languageName, languageNameIn } from '../procedureWork';

export function languageProblem(code: string, used: string[], t: UiText = (key) => key) {
  if (!code) return t('Choose a language or enter a code.');
  if (!languageCode.test(code))
    return t(
      'Use two or three lowercase letters and an optional uppercase region, like es or fr-CA.',
    );
  if (used.includes(code))
    return formatUi(t('{name} is already in use. Choose a different language.'), {
      name: languageOption(code).name,
    });
  return null;
}

export function draftLanguages(source: string, translations: string[], t?: UiText) {
  const codes = [source, ...translations];
  return codes.map((value, index) => ({
    value,
    // Block every duplicate in the list, but direct the author to the later
    // copy when a code was typed or came from a restored draft.
    used: codes.filter((_, n) => n !== index),
    problem: languageProblem(value, codes.slice(0, index), t),
  }));
}

// Give the three languages with localized station prompts the first positions.
// Keep the other short codes and common variants searchable without a network request.
const first = ['en', 'es', 'fr'];
const codes = (
  'aa ab ae af ak am an ar as av ay az ba be bg bh bi bm bn bo br bs ca ce ch co cr cs cu cv cy ' +
  'da de dv dz ee el eo et eu fa ff fi fj fo fy ga gd gl gn gu gv ha he hi ho hr ht hu hy hz ' +
  'ia id ie ig ii ik io is it iu ja jv ka kg ki kj kk kl km kn ko kr ks ku kv kw ky la lb lg ' +
  'li ln lo lt lu lv mg mh mi mk ml mn mr ms mt my na nb nd ne ng nl nn no nr nv ny oc oj om or ' +
  'os pa pi pl ps pt qu rm rn ro ru rw sa sc sd se sg si sk sl sm sn so sq sr ss st su sv sw ' +
  'ta te tg th ti tk tl tn to tr ts tt tw ty ug uk ur uz ve vi vo wa wo xh yi yo za zh zu ' +
  'ckb fil haw hmn yue en-AU en-CA en-GB en-US es-ES es-MX es-US fr-CA fr-FR pt-BR pt-PT ' +
  'zh-CN zh-HK zh-TW'
).split(' ');

function searchable(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

export function languageOption(code: string) {
  // Some Intl data exposes both “tl” and “fil” as Filipino. Keep the two
  // distinct so choosing a language by name does not change the stored code.
  const name = code === 'tl' ? 'Tagalog' : languageName(code);
  const local = code === 'tl' ? name : languageNameIn(code, code);
  const native = local === code || local === name ? '' : local[0].toUpperCase() + local.slice(1);
  const label = native ? name + ' · ' + native : name;
  return { code, name, native, label };
}

function indexedLanguage(code: string) {
  const item = languageOption(code);
  const exact = [item.name, item.native, code].map(searchable);
  const region = code.split('-')[1];
  let country = '';
  if (region) {
    try {
      country = new Intl.DisplayNames(['en'], { type: 'region' }).of(region) ?? '';
    } catch {
      // Names and codes are still searchable without a region dictionary.
    }
  }
  return { ...item, exact, search: exact.join(' ') + ' ' + searchable(country) };
}

let options: ReturnType<typeof indexedLanguage>[] | undefined;

export function findLanguages(query: string) {
  options ??= first
    .map(indexedLanguage)
    .concat(codes.map(indexedLanguage).sort((a, b) => a.name.localeCompare(b.name, 'en')));
  const term = searchable(query);
  if (!term) return options;
  const words = term.split(/\s+/);
  const matches = options.filter((option) => words.every((word) => option.search.includes(word)));
  return matches.sort((a, b) => Number(b.exact.includes(term)) - Number(a.exact.includes(term)));
}

export function languagePreference(owner: Pick<LeanOwner, 'context' | 'valid'>, mode: GuideMode) {
  const { instance_id, actor_sid } = owner.context;
  const key = 'companion.procedures.language.v1/' + mode + '/' + instance_id + '/' + actor_sid;
  return {
    key,
    read() {
      if (!owner.valid()) return;
      try {
        const value = localStorage.getItem(key);
        return value && languageCode.test(value) ? value : undefined;
      } catch {
        return undefined;
      }
    },
    save(code: string | undefined) {
      if (!owner.valid() || (code !== undefined && !languageCode.test(code))) return false;
      try {
        if (code === undefined) localStorage.removeItem(key);
        else localStorage.setItem(key, code);
        return localStorage.getItem(key) === (code ?? null);
      } catch {
        return false;
      }
    },
  };
}

type Revision = {
  content: Pick<ProcedureContent, 'language' | 'steps' | 'translations' | 'procedure_id'>;
  selected: Pick<ProcedureSummary, 'status' | 'languages' | 'revision'>;
};

// The current station revision can differ from the release pinned to a job.
// Never substitute a different region, a different release or a partial translation.
export function readingCopy(
  { content, selected }: Revision,
  preference?: string,
  explicit?: string,
) {
  const source = content.language;
  const languages = [source];
  for (const code of selected.languages) {
    if (languages.includes(code) || !languageCode.test(code)) continue;
    const copies = content.translations?.filter((entry) => entry.language === code);
    if (copies?.length === 1 && copies[0].steps.length === content.steps.length)
      languages.push(code);
  }
  const preferred = selected.status === 'approved' ? preference : undefined;
  const missing = preferred && !languages.includes(preferred) ? preferred : undefined;
  const language =
    explicit && languages.includes(explicit)
      ? explicit
      : preferred && !missing
        ? preferred
        : source;
  return { source, language, languages, preferred, missing };
}

export function useReadingLanguage(
  owner: Pick<LeanOwner, 'context' | 'valid'>,
  detail: Revision & { context: ServiceContext },
) {
  const mode = useContext(GuideModeContext);
  const { content, selected } = detail;
  const storage =
    mode &&
    selected.status === 'approved' &&
    sameContext(detail.context, owner.context) &&
    owner.valid()
      ? languagePreference(owner, mode)
      : undefined;
  // Read once when opening a revision. A change from another window must not
  // replace the instructions or answers while someone is working.
  const read = () => ({ key: storage?.key, code: storage?.read(), failed: false });
  const [saved, update] = useState(read);
  const setting = saved.key === storage?.key ? saved : read();
  if (setting !== saved) update(setting);
  const book = useContext(LeanDraftContext);
  const identity = [content.procedure_id, selected.revision];
  const [explicit, select] = useLeanDraft<string | undefined>(['language', ...identity], () => {
    // A run begun in the default language has no manual selection yet.
    // Resume its original checks before applying a newly changed preference.
    if (!book || selected.status !== 'approved') return setting.code;
    return (
      selected.languages.find((code) => {
        const key = draftKey(book.scope, ['run', ...identity, code]);
        const run = book.values.get(key) as ProcedureRun | undefined;
        return run && hasRunEntries(run);
      }) ?? setting.code
    );
  });
  const copy = readingCopy(detail, setting.code, explicit);
  function remember(code: string | undefined) {
    if (!storage || (code !== undefined && code !== copy.language)) return;
    if (!storage.save(code)) {
      update({ ...setting, failed: true });
      return;
    }
    update({ ...setting, code, failed: false });
  }
  return { ...copy, select, remember: storage ? remember : undefined, failed: setting.failed };
}
