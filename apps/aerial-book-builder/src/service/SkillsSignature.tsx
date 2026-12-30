import { useUiText } from './interfaceLanguage';
import type { SkillsSignature } from './skillsClient';
import { SignaturePad, Strokes, type SignatureProps } from './SignaturePad';

export function SignatureEvidence({ signature }: { signature: SkillsSignature }) {
  const t = useUiText();
  return (
    <div>
      <strong>
        {t('Signed ·')} {signature.name}
      </strong>
      {!!signature.ink.length && (
        <svg
          viewBox="0 0 400 100"
          className="skills-ink"
          role="img"
          aria-label={t('Signature of') + ' ' + signature.name}
        >
          <Strokes ink={signature.ink} />
        </svg>
      )}
    </div>
  );
}

export function SignTraining(props: SignatureProps) {
  const t = useUiText();
  return <SignaturePad {...props} t={t} />;
}
