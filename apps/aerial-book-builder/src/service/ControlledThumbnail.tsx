import { useEffect, useRef, useState } from 'react';
import { FileImage, FileText, FileVideo, FileSpreadsheet } from 'lucide-react';
import type { ControlledClient } from './controlledClient';
import { fileTypes, isVideo, streamed, sheetMime } from './controlledMedia/formats';
import { wordMime } from './procedureManuals/manual';
import type { LibraryItem, thumbnailQueue } from './controlledLibrary';

export function ControlledThumbnail({
  item,
  client,
  queue,
}: {
  item: LibraryItem;
  client: ControlledClient;
  queue: ReturnType<typeof thumbnailQueue>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<'waiting' | 'shown' | 'unavailable'>('waiting');
  const { publication, card } = item;
  const file = card?.file;
  useEffect(() => {
    const element = canvas.current;
    if (!element || !file) return;
    const controller = new AbortController();
    const { signal } = controller;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      void queue(async () => {
        signal.throwIfAborted();
        const { bytes } = await client.original({ publication, definition: { file } }, signal);
        signal.throwIfAborted();
        if (file.media_type === 'application/pdf') {
          const { renderFirstPage } = await import('./controlledPdf');
          await renderFirstPage(bytes, element, signal);
        } else {
          const image = await createImageBitmap(new Blob([bytes], { type: file.media_type }));
          try {
            signal.throwIfAborted();
            const scale = Math.min(420 / image.width, 240 / image.height);
            element.width = Math.ceil(image.width * scale);
            element.height = Math.ceil(image.height * scale);
            element.getContext('2d')!.drawImage(image, 0, 0, element.width, element.height);
          } finally {
            image.close();
          }
        }
        signal.throwIfAborted();
        setState('shown');
      }).catch(() => {
        if (!signal.aborted) setState('unavailable');
      });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      controller.abort();
    };
  }, [client, file, publication, queue]);

  if (file && streamed(file)) {
    const Icon = isVideo(file.media_type)
      ? FileVideo
      : file.media_type === sheetMime
        ? FileSpreadsheet
        : FileText;
    return (
      <span className="cd-thumbnail cd-form-thumb" aria-hidden="true">
        <Icon size={28} />
        <small>{fileTypes[file.media_type][0].toUpperCase()}</small>
      </span>
    );
  }
  if (file?.media_type === wordMime)
    return (
      <span className="cd-thumbnail cd-form-thumb" aria-hidden="true">
        <FileText size={28} />
        <small>Word manual</small>
      </span>
    );
  if (publication.kind === 'form')
    return (
      <span className="cd-thumbnail cd-form-thumb" aria-hidden="true">
        {card?.field_labels.map((name) => (
          <span key={name}>{name}</span>
        ))}
        {card && card.field_count > card.field_labels.length && (
          <small>+ {card.field_count - card.field_labels.length} more</small>
        )}
        {!card && <FileText size={28} />}
      </span>
    );
  return (
    <span className="cd-thumbnail" aria-hidden="true">
      {state !== 'shown' && (
        <span className="cd-thumb-state">
          <FileImage size={25} />
          {state === 'unavailable' ? 'Preview unavailable' : file ? 'Loading preview…' : null}
        </span>
      )}
      {file && <canvas ref={canvas} data-preview={state} />}
    </span>
  );
}
