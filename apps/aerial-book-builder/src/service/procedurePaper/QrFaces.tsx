import { useUiText } from '../interfaceLanguage';
import type { CSSProperties, ReactNode } from 'react';
import { CheckCircle2, CircleDashed } from 'lucide-react';
import type { SopCards } from '../generated/types.gen';
import { cardFace } from '../instructionPaper';
import { LeanQr } from '../LeanShared';
import '../tasks/taskCards.css';

export type CutSize = 'large' | 'small';

export function CardSize({ size, change }: { size: CutSize; change: (size: CutSize) => void }) {
  const t = useUiText();
  return (
    <label>
      {t('Cut size')}
      <select value={size} onChange={(e) => change(e.target.value === 'small' ? 'small' : 'large')}>
        <option value="large">{t('7 × 5 inches')}</option>
        <option value="small">{t('6 × 4 inches')}</option>
      </select>
    </label>
  );
}

export function QrFaces({
  grid,
  code,
  children,
  size,
  cards,
  footer,
}: {
  grid: string[];
  code: string;
  children: ReactNode;
  size: CutSize;
  cards?: SopCards | null;
  footer: (passed: boolean) => ReactNode;
}) {
  return (
    <div className="task-faces" data-size={size}>
      {(cards?.passed_first ? [true, false] : [false, true]).map((passed) => {
        const face = cardFace(cards, passed);
        const style = cards
          ? ({
              '--face': face.background,
              '--face-text': face.text,
            } as CSSProperties)
          : undefined;
        return (
          <div className="task-paper-page" key={String(passed)}>
            <article
              className="task-card"
              data-fit=""
              data-face={passed ? 'green' : 'red'}
              style={style}
              data-custom={cards ? true : undefined}
            >
              <header>
                {passed ? <CheckCircle2 aria-hidden /> : <CircleDashed aria-hidden />}
                <strong>{face.label}</strong>
                <span>{cards ? face.cue : passed ? 'Green side' : 'Red side'}</span>
              </header>
              <div className="task-card-info">
                <div>
                  {children}
                  {!passed && cards?.pending_note && (
                    <p>
                      <bdi>{cards.pending_note}</bdi>
                    </p>
                  )}
                </div>
                <div className="task-card-code">
                  <LeanQr grid={grid} label={code} />
                  <b>Scan in Procedures</b>
                  <span>{code}</span>
                </div>
              </div>
              <footer>{footer(passed)}</footer>
            </article>
          </div>
        );
      })}
    </div>
  );
}
