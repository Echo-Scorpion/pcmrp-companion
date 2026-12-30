import type { LabelSource, ReceiverBox } from './receiverLabels';

export function ReceiverBoxLabel({ source, box }: { source: LabelSource; box: ReceiverBox }) {
  const inspection = box.area === 'Hold';
  return (
    <section className="receiver-box-label" data-area={box.area}>
      <div className="receiver-box-banner">
        <strong>{inspection ? 'INSPECTION HOLD' : 'STORES'}</strong>
        {inspection && <b>DO NOT USE</b>}
        <span>
          Box {box.position} of {box.total}
        </span>
      </div>
      <div className="receiver-box-part">{source.part}</div>
      <div className="receiver-box-count">
        <strong>
          {box.quantity} {source.unit}
        </strong>
        <span>Received {source.received}</span>
      </div>
      <div className="receiver-box-ids">
        <span>
          Receiver <b>{source.receiver}</b>
        </span>
        <span>
          PO <b>{source.po}</b>
        </span>
        <span>
          Packing slip <b>{source.slip}</b>
        </span>
      </div>
      <div className="receiver-box-origin">
        {box.reference ? (
          <strong>Check label {box.reference}</strong>
        ) : (
          'Receipt record · PO revision ' + source.revision
        )}
        {' · '}Practice copy · Verify physical count
      </div>
    </section>
  );
}

export function ReceiverLabelSheet({
  source,
  boxes,
}: {
  source: LabelSource;
  boxes: ReceiverBox[];
}) {
  return (
    <article className="po-print-sheet po-label-sheet" aria-hidden="true">
      {boxes.map((box) => (
        <ReceiverBoxLabel key={box.area + box.position} source={source} box={box} />
      ))}
    </article>
  );
}
