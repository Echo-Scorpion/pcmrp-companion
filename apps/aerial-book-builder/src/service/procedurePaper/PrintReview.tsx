import { useUiText } from '../interfaceLanguage';
import type { SopPaper } from '../generated/types.gen';
import { cardFace, pageColours, customColours } from '../instructionPaper';
import { LeanImage } from '../LeanShared';
import './settings.css';

export function PrintReview({ paper }: { paper?: SopPaper | null }) {
  const t = useUiText();
  if (!paper) return null;
  const { brand, cards } = paper;
  const colors = pageColours(paper);
  return (
    <div className="lean-stack tight instruction-review">
      <strong>{t('Print settings for this revision')}</strong>
      <div>
        {paper.orientation === 'landscape' ? t('Landscape') : t('Portrait')} {t('· Up to')}{' '}
        {paper.steps_per_page ?? 4} {t('steps per page')}
        {paper.cover && ' ' + t('· Cover sheet')}
        {paper.full_images && ' ' + t('· Full-width images')}
        {paper.watermark && (
          <>
            {' '}
            {t('· Watermark “')}
            <bdi>{paper.watermark}</bdi>”
          </>
        )}
      </div>
      <div className="lean-line">
        {!brand ? (
          t('UTEM badge')
        ) : !brand.logo && !brand.name ? (
          t('No company mark')
        ) : (
          <bdi>{brand.name}</bdi>
        )}
        {brand?.logo && (
          <>
            <LeanImage photo={brand.logo} />
            <span>{brand.logo.alt}</span>
          </>
        )}
      </div>
      {customColours(paper) ? (
        <div className="instruction-swatches">
          <b
            style={{
              backgroundColor: colors.header,
              color: colors.headerText,
              borderColor: colors.border,
            }}
          >
            {t('Header ·')} {colors.header} · {colors.headerText}
          </b>
          <b
            style={{
              backgroundColor: colors.footer,
              color: colors.footerText,
              borderColor: colors.border,
            }}
          >
            {t('Footer ·')} {colors.footer} · {colors.footerText}
          </b>
          <span>
            {t('Border ·')} {colors.border}
          </span>
        </div>
      ) : (
        <span>
          {t('Header and border ·')} {paper.colour ?? t('navy')}
        </span>
      )}
      {cards && (
        <>
          <strong>{t('QR cards in print order')}</strong>
          <div className="instruction-swatches">
            {(cards.passed_first ? [true, false] : [false, true]).map((passed) => {
              const face = cardFace(cards, passed);
              return (
                <b
                  key={face.cue}
                  style={{
                    backgroundColor: face.background,
                    color: face.text,
                    borderColor: face.background,
                  }}
                >
                  {face.cue} · <bdi>{face.label}</bdi>
                  {!passed && cards.pending_note && (
                    <>
                      <br />
                      <bdi>{cards.pending_note}</bdi>
                    </>
                  )}
                </b>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
