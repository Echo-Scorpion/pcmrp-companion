import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import { ImagePlus, Search, X } from 'lucide-react';
import type { LeanPhoto } from '../generated/types.gen';
import { LeanImage, LeanPhotoInput, LeanProblem } from '../LeanShared';
import { SavedPhotos } from '../KanbanDesign';
import { useLeanTask } from '../leanHooks';
import type { LeanOwner } from '../leanClient';
import {
  attachPhoto,
  captionLimit,
  commonsLicense,
  creditFor,
  defaultProjectContact,
  normalizeWords,
  openSearch,
  searchPhotos,
  sourcePage,
  type Choice,
  type PhotoPage,
} from './photoSearch';
import './photos.css';

type Props = {
  owner: LeanOwner;
  photo?: LeanPhoto | null;
  choose: (photo: LeanPhoto | null) => void;
  reading: (value: boolean) => void;
  verify: (signal: AbortSignal) => Promise<void>;
};

function Source({ id, creator }: { id: number; creator: string | null }) {
  const t = useUiText();
  return (
    <div className="kb-public-credit">
      <span>{creator ? creator + ' · ' : ''}Wikimedia Commons · CC0 1.0</span>
      <small>
        {t('Source ·')} <code>{sourcePage(id)}</code>
      </small>
      <small>
        {t('License ·')} <code>{commonsLicense}</code>
      </small>
    </div>
  );
}

export function PhotoSource({ photo }: { photo: LeanPhoto }) {
  const t = useUiText();
  const credit = creditFor(photo);
  if (!credit) return null;
  return (
    <details className="kb-fold">
      <summary>{t('Image source · Wikimedia Commons')}</summary>
      <p>{credit.caption}</p>
      <Source {...credit} />
    </details>
  );
}

function Review({
  item,
  owner,
  photo,
  choose,
  reading,
  verify,
  back,
}: Props & { item: Choice; back: () => void }) {
  const t = useUiText();
  const limit = captionLimit(item);
  const [caption, describe] = useState('');
  const [checked, confirm] = useState(false);
  const [visible, decoded] = useState<boolean>();
  const task = useLeanTask();
  function attach() {
    if (task.busy || !visible || !checked) return;
    reading(true);
    void task
      .run(async (signal) => {
        const selected = attachPhoto(item, caption, checked);
        await verify(signal);
        signal.throwIfAborted();
        if (!owner.valid() || !owner.supervise)
          throw new Error(t('Reopen Kanban to check supervisor access.'));
        return selected;
      }, choose)
      .finally(() => reading(false));
  }
  return (
    <section className="lean-stack tight" aria-label={t('Review public photo')}>
      <div className="lean-line">
        <h4>{t('Check this photo')}</h4>
        <button type="button" disabled={task.busy} onClick={back}>
          {t('Back to photos')}
        </button>
      </div>
      <img
        alt={item.title}
        src={'data:' + item.mime + ';base64,' + item.data}
        onLoad={({ currentTarget: image }) =>
          decoded(
            image.naturalWidth > 0 &&
              image.naturalHeight > 0 &&
              Math.max(image.naturalWidth, image.naturalHeight) <= 500,
          )
        }
        onError={() => decoded(false)}
      />
      {visible === false && (
        <LeanProblem message={t('The photo results could not be verified. Search again.')} />
      )}
      <p>{item.title}</p>
      <Source {...item} />
      <p>
        {t(
          'Check the source and the actual part. Skip pictures with identifiable people, private details or branding. A public license cannot confirm the correct size, finish or rating.',
        )}
      </p>
      <label>
        {t('Part photo description')}
        <input
          autoComplete="off"
          maxLength={limit}
          placeholder={t('Flat steel washer')}
          value={caption}
          onChange={(event) => {
            describe(event.target.value);
            confirm(false);
            task.clearError();
          }}
        />
      </label>
      <small>
        {t('Optional. Leave blank to use the photo title.')} {limit - caption.length}{' '}
        {t('characters left. The source will stay with the card.')}
      </small>
      <label className="lean-check">
        <input
          type="checkbox"
          checked={checked}
          disabled={!visible || task.busy}
          onChange={(event) => confirm(event.target.checked)}
        />
        {t('I checked the source, suitability for reuse and match to the part.')}
      </label>
      <LeanProblem message={task.error} />
      <div className="lean-actions">
        <button
          className="lean-primary"
          type="button"
          disabled={task.busy || !visible || !checked}
          onClick={attach}
        >
          {task.busy ? t('Checking card…') : photo ? t('Replace card photo') : t('Use this photo')}
        </button>
        <small>{t('The card stays unsaved until you save it or send it for review.')}</small>
      </div>
    </section>
  );
}

function PublicSearch({
  contact,
  close,
  ...props
}: Props & { contact: string; close: () => void }) {
  const t = useUiText();
  const { owner } = props;
  const [words, type] = useState('');
  const normalized = normalizeWords(words);
  const [approved, allow] = useState(false);
  const [results, show] = useState<PhotoPage>();
  const [selected, review] = useState<Choice>();
  const task = useLeanTask();
  function search(offset: number) {
    if (!approved || !normalized || task.busy) return;
    show(undefined);
    void task.run((signal) => searchPhotos(owner, words, offset, approved, contact, signal), show);
  }
  return (
    <section
      className="lean-stack kb-public-search"
      aria-label={t('Search Wikimedia Commons')}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement)
          event.preventDefault();
      }}
    >
      <div className="lean-line">
        <h4>Wikimedia Commons</h4>
        <button type="button" onClick={close}>
          <X size={15} />
          {t('Close search')}
        </button>
      </div>
      {selected ? (
        <Review {...props} item={selected} back={() => review(undefined)} />
      ) : (
        <>
          <p>
            {t(
              'Search public CC0 photos using generic words only. Leave out company, customer and supplier names, order numbers, part codes and private details.',
            )}
          </p>
          <label>
            {t('Public search words')}
            <input
              type="search"
              autoComplete="off"
              spellCheck={false}
              maxLength={48}
              placeholder={t('steel washer')}
              value={words}
              disabled={task.busy}
              onChange={(event) => {
                type(event.target.value);
                allow(false);
                show(undefined);
                task.clearError();
              }}
            />
          </label>
          <small>
            {t('Use up to five words of 2 to 24 letters each. Letters A to Z and spaces only.')}
          </small>
          {words && !normalized && (
            <p role="alert" className="lean-caution">
              {t('Enter generic words only. Remove numbers, codes and punctuation.')}
            </p>
          )}
          <p>
            {t('Each search sends')}{' '}
            {normalized ? <strong>“{normalized}”</strong> : t('the search words')}{' '}
            {contact === defaultProjectContact
              ? t('and UTEM’s public contact page')
              : t('and the project’s public contact page')}{' '}
            <code>{contact}</code>{' '}
            {t(
              'to Wikimedia. Wikimedia also sees this connection’s IP address. Card fields stay here.',
            )}
          </p>
          <label className="lean-check">
            <input
              type="checkbox"
              disabled={!normalized || task.busy}
              checked={approved}
              onChange={(event) => {
                allow(event.target.checked);
                show(undefined);
                task.clearError();
              }}
            />
            {t('I checked the words and agree to send this public search to Wikimedia.')}
          </label>
          <div className="lean-actions">
            <button
              type="button"
              disabled={!approved || !normalized || task.busy}
              onClick={() => search(0)}
            >
              <Search size={15} />
              {t('Search Wikimedia')}
            </button>
            {task.busy && <span role="status">{t('Looking for reusable images…')}</span>}
          </div>
          <LeanProblem message={task.error} />
          {results && (
            <>
              {results.items.length ? (
                <div className="kb-photos">
                  {results.items.map((item) => (
                    <button type="button" key={item.id} onClick={() => review(item)}>
                      <LeanImage photo={{ mime: item.mime, data: item.data, alt: item.title }} />
                      <span>
                        {t('Review photo')}
                        <small>
                          {item.creator ?? 'Wikimedia Commons'} {t('· CC0')}
                        </small>
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <p role="status">
                  {t(
                    'No eligible photos on this page. Try another term, reuse a saved photo or choose a photo from this device.',
                  )}
                </p>
              )}
              {results.skipped && (
                <small>
                  {t('Some images were unavailable or did not pass the file and reuse checks.')}
                </small>
              )}
              {(!!results.offset || results.next_offset !== null) && (
                <div className="lean-actions">
                  <button
                    type="button"
                    disabled={!results.offset}
                    onClick={() => search(results.offset - 6)}
                  >
                    {t('Previous photos')}
                  </button>
                  <span>
                    {t('Page')} {results.offset / 6 + 1}
                  </span>
                  <button
                    type="button"
                    disabled={results.next_offset === null}
                    onClick={() => results.next_offset !== null && search(results.next_offset)}
                  >
                    {t('Next photos')}
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

export function CardImages(props: Props) {
  const t = useUiText();
  const { photo, choose, owner, reading } = props;
  const [contact, setContact] = useState('');
  const task = useLeanTask();
  const credit = creditFor(photo);
  const close = () => setContact('');
  return (
    <>
      {photo && credit && (
        <div className="lean-photo-field">
          <LeanImage photo={photo} />
          <strong>{credit.caption}</strong>
          <PhotoSource photo={photo} />
          <button
            type="button"
            onClick={() => {
              close();
              choose(null);
            }}
          >
            {t('Remove photo')}
          </button>
        </div>
      )}
      <LeanPhotoInput
        optionalCaption
        photo={credit ? null : photo}
        reading={reading}
        change={(next) => {
          close();
          choose(next);
        }}
        labels={
          credit
            ? {
                checkPhoto: 'Replace photo from this device',
                caption: 'Image description',
                remove: 'Remove photo',
              }
            : undefined
        }
      />
      <SavedPhotos
        owner={owner}
        choose={(next) => {
          close();
          choose(next);
        }}
      />
      {owner.supervise &&
        owner.valid() &&
        (contact ? (
          <PublicSearch
            {...props}
            contact={contact}
            close={close}
            choose={(selection) => {
              close();
              choose(selection);
            }}
          />
        ) : (
          <div className="lean-stack tight">
            <div className="lean-actions">
              <button
                type="button"
                disabled={task.busy}
                onClick={() => void task.run((signal) => openSearch(owner, signal), setContact)}
              >
                <ImagePlus size={15} />
                {task.busy ? t('Checking access…') : t('Search public images')}
              </button>
              <small>{t('Review what goes to Wikimedia before searching.')}</small>
            </div>
            <LeanProblem message={task.error} />
          </div>
        ))}
    </>
  );
}
