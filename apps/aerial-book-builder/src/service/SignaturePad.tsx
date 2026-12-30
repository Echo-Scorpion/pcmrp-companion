import { useRef, type PointerEvent } from 'react';
import type { SkillsSignature } from './skillsClient';

type Stroke = SkillsSignature['ink'][number];

export function Strokes({ ink }: { ink: Stroke[] }) {
  return (
    <>
      {ink.map((line, index) => (
        <polyline
          key={index}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
          points={line.map(([x, y]) => x + ',' + y).join(' ')}
        />
      ))}
    </>
  );
}

export type SignatureProps = {
  value: SkillsSignature;
  change: (next: SkillsSignature) => void;
  label: string;
  witnessed?: boolean;
  station?: boolean;
};
type SignatureText = (
  key:
    | 'Type your full name'
    | 'Add a handwritten signature (optional)'
    | 'Use a pen, mouse or finger in the box. Your typed signature also works on its own.'
    | 'Draw your signature'
    | 'Clear drawing'
    | 'The drawing is full. Clear it to start again.'
    | 'Your name, training assignment, station account and time go to your trainer.'
    | 'Your sign-in and the time are saved with this signature.',
) => string;

export function SignatureDrawing({
  value,
  change,
  label,
  t,
}: SignatureProps & { t: SignatureText }) {
  const active = useRef<number | null>(null);
  const size = value.ink.reduce((n, s) => n + s.length, 0);
  function point(e: PointerEvent<SVGSVGElement>): [number, number] {
    const box = e.currentTarget.getBoundingClientRect();
    const coordinate = (v: number, scale: number) =>
      Math.max(0, Math.min(scale, Math.round(v * scale)));
    return [
      coordinate((e.clientX - box.left) / box.width, 400),
      coordinate((e.clientY - box.top) / box.height, 100),
    ];
  }
  function draw(e: PointerEvent<SVGSVGElement>) {
    if (e.pointerId !== active.current || size >= 2000) return;
    const prior = value.ink.at(-1);
    if (!prior || prior.length >= 600) return;
    const at = point(e);
    if (prior.at(-1)?.join(',') === at.join(',')) return;
    change({ ...value, ink: [...value.ink.slice(0, -1), [...prior, at]] });
  }
  return (
    <>
      <svg
        className="skills-ink skills-pad"
        viewBox="0 0 400 100"
        aria-label={label}
        role="img"
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0 || size > 1998 || value.ink.length >= 30) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          active.current = e.pointerId;
          const at = point(e);
          change({ ...value, ink: [...value.ink, [at, at]] });
        }}
        onPointerMove={draw}
        onPointerUp={(e) => {
          if (active.current !== e.pointerId) return;
          draw(e);
          active.current = null;
        }}
        onPointerCancel={() => {
          active.current = null;
        }}
        onLostPointerCapture={() => {
          active.current = null;
        }}
      >
        <Strokes ink={value.ink} />
      </svg>
      <button type="button" onClick={() => change({ ...value, ink: [] })}>
        {t('Clear drawing')}
      </button>
      {(size > 1998 || value.ink.length >= 30) && (
        <p className="lean-caution">{t('The drawing is full. Clear it to start again.')}</p>
      )}
    </>
  );
}

export function SignaturePad({
  t,
  value,
  change,
  label,
  witnessed,
  station,
}: SignatureProps & { t: SignatureText }) {
  return (
    <div className="lean-stack tight">
      <label>
        {label}
        <input
          required
          autoComplete="off"
          maxLength={96}
          placeholder={t('Type your full name')}
          value={value.name}
          onChange={(e) => change({ ...value, name: e.target.value })}
        />
      </label>
      <details>
        <summary>{t('Add a handwritten signature (optional)')}</summary>
        <p>
          {t('Use a pen, mouse or finger in the box. Your typed signature also works on its own.')}
        </p>
        <SignatureDrawing t={t} value={value} change={change} label={t('Draw your signature')} />
      </details>
      {station ? (
        <small>
          {t('Your name, training assignment, station account and time go to your trainer.')}
        </small>
      ) : (
        !witnessed && <small>{t('Your sign-in and the time are saved with this signature.')}</small>
      )}
    </div>
  );
}
