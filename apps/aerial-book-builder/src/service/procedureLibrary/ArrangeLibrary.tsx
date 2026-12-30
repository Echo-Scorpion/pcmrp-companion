import {
  ArrowDown,
  ArrowUp,
  CornerLeftUp,
  FolderOpen,
  GripVertical,
  RefreshCw,
} from 'lucide-react';
import { useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import { useUiText } from '../interfaceLanguage';
import { LeanHeading, LeanLoading, LeanProblem } from '../LeanShared';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData, useLeanTask } from '../leanHooks';
import { readCatalog } from './libraryClient';
import { branch, parentPath, positionChange, shownPath, type BranchItem } from './order';
import './order.css';

type Props = { owner: LeanOwner; start: string; close: (changed: boolean) => void };

export default function ArrangeLibrary({ owner, start, close }: Props) {
  const t = useUiText();
  const catalog = useLeanData(owner, readCatalog, { search: '', complete: true });
  const [folder, browse] = useState(start);
  const [moved, confirm] = useState<BranchItem>();
  const [over, highlight] = useState<string>();
  const drag = useRef<BranchItem | null>(null);
  const focus = useRef<string | undefined>(undefined);
  const region = useRef<HTMLDivElement>(null);
  const task = useLeanTask();
  const { data } = catalog;
  const order = data?.layout;
  const current = order?.codes.has(folder) ? folder : '';
  const location = shownPath(order, current);
  const above = parentPath(location);
  const parent = order?.originals.get(above) ?? '';
  const choices = order && data ? branch(data.rows, order, current, !!data.governed) : undefined;

  useLayoutEffect(() => {
    if (!data || task.busy || !region.current || !focus.current) return;
    const next = Array.from(region.current.querySelectorAll<HTMLElement>('[data-place]')).find(
      (el) => el.dataset.place === focus.current,
    );
    if (next) {
      (next.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? next).focus({
        preventScroll: true,
      });
      next.scrollIntoView({ block: 'nearest' });
    }
    focus.current = undefined;
  }, [data, task.busy]);

  function visit(name: string) {
    drag.current = null;
    highlight(undefined);
    task.clearError();
    browse(name);
  }

  function move(item: BranchItem, anchor?: BranchItem) {
    if (!order || !owner.supervise || !owner.valid() || task.busy) return;
    const body = positionChange(order, item, anchor);
    if (!body) return;
    focus.current = item.key;
    void task.run(
      (signal) => lean.sopOrganize(owner, body, signal),
      () => {
        confirm(item);
        if (body.action === 'promote') browse(parent);
        catalog.reload();
      },
    );
  }

  function list(items: BranchItem[], label: string) {
    const drop = (event: DragEvent, target: BranchItem, save = false) => {
      const row = drag.current;
      if (
        !row ||
        !order ||
        !items.includes(target) ||
        !positionChange(order, row, target) ||
        task.busy
      )
        return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (!save) highlight(target.key);
      else {
        drag.current = null;
        highlight(undefined);
        move(row, target);
      }
    };
    if (!items.length) return null;
    return (
      <section className="pl-main pl-order">
        <h3>
          {label} · {items.length}
        </h3>
        <ol aria-label={label}>
          {items.map((item, index) => {
            const { content } = item;
            const title = content ? content.procedure_id + ' · ' + content.title : item.title;
            const destination = t('Move to') + ' ' + (above || t('All folders'));
            return (
              <li
                key={item.key}
                tabIndex={-1}
                data-place={item.key}
                className={over === item.key ? 'pl-order-target' : ''}
                draggable={items.length > 1 && !task.busy}
                onDragStart={(event) => {
                  drag.current = item;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', item.key);
                }}
                onDragEnd={() => {
                  drag.current = null;
                  highlight(undefined);
                }}
                onDragOver={(event) => drop(event, item)}
                onDragLeave={() => highlight(undefined)}
                onDrop={(event) => drop(event, item, true)}
              >
                <span className="pl-order-index">
                  {index + 1}
                  {items.length > 1 && <GripVertical size={16} aria-hidden />}
                </span>
                {item.folder ? (
                  <button
                    type="button"
                    className="pl-order-folder"
                    onClick={() => visit(item.folder!)}
                  >
                    <FolderOpen size={17} aria-hidden />
                    {item.title}
                  </button>
                ) : (
                  <div>
                    <strong>{title}</strong>
                    <small>
                      {t('· Revision')} {content?.revision} · {content?.revision_note}
                    </small>
                  </div>
                )}
                <div className="pl-order-actions">
                  <button
                    type="button"
                    disabled={!index}
                    aria-label={t('Move earlier') + ' · ' + title}
                    title={t('Move earlier')}
                    onClick={() => move(item, items[index - 1])}
                  >
                    <ArrowUp size={16} aria-hidden />
                  </button>
                  <button
                    type="button"
                    disabled={index === items.length - 1}
                    aria-label={t('Move later') + ' · ' + title}
                    title={t('Move later')}
                    onClick={() => move(item, items[index + 1])}
                  >
                    <ArrowDown size={16} aria-hidden />
                  </button>
                  {item.promote && (
                    <button
                      type="button"
                      aria-label={t('Move up one level') + ' · ' + item.title}
                      title={destination}
                      onClick={() => move(item)}
                    >
                      <CornerLeftUp size={16} aria-hidden />
                      {t('Move up one level')}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </section>
    );
  }
  return (
    <>
      <LeanHeading title={t('Arrange library')} back={task.busy ? undefined : () => close(!!moved)}>
        <button
          type="button"
          disabled={task.busy}
          onClick={() => {
            task.clearError();
            catalog.reload();
          }}
        >
          <RefreshCw size={16} />
          {t('Refresh')}
        </button>
        <button type="button" disabled={task.busy} onClick={() => close(!!moved)}>
          {t('Done')}
        </button>
      </LeanHeading>
      <div className="lean-body lean-stack pl-library" ref={region}>
        <p>
          {t(
            'Use arrows or drag within a list. Changes appear for the whole team and leave approved files and links intact.',
          )}
        </p>
        <LeanProblem message={task.error} />
        {!data ? (
          <LeanLoading {...catalog} />
        ) : !order?.snapshot || !choices ? (
          <LeanProblem message={t('Reopen Procedures to check your access.')} />
        ) : (
          <fieldset className="lean-stack pl-order-controls" disabled={task.busy}>
            <nav className="lean-actions" aria-label={t('Folder list')}>
              <button
                type="button"
                aria-current={!current ? 'page' : undefined}
                onClick={() => visit('')}
              >
                {t('All folders')}
              </button>
              {location &&
                location.split(' / ').map((name, i, parts) => {
                  const path = parts.slice(0, i + 1).join(' / ');
                  const source = order.originals.get(path);
                  return (
                    source && (
                      <button
                        type="button"
                        key={source}
                        aria-current={source === current ? 'page' : undefined}
                        onClick={() => visit(source)}
                      >
                        {name}
                      </button>
                    )
                  );
                })}
            </nav>
            {moved && (
              <small role="status">
                {t('Saved')} · {moved.title}
              </small>
            )}
            {list(choices.folders, t('Folders'))}
            {list(choices.instructions, t('Procedures'))}
            {!choices.folders.length && !choices.instructions.length && (
              <p>{t('No matching approved procedures.')}</p>
            )}
          </fieldset>
        )}
      </div>
    </>
  );
}
