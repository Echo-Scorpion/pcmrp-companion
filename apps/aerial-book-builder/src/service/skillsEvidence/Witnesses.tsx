import { useUiText } from '../interfaceLanguage';
import type { SkillsSignatures } from '../generated/types.gen';
import { SignTraining, SignatureEvidence } from '../SkillsSignature';
import type { Pair } from './witnessRules';

export function Witnesses({ pair }: { pair: SkillsSignatures }) {
  const t = useUiText();
  return (
    <div className="skills-signature-pair">
      {(['trainer', 'operator'] as const).map((role) => (
        <section key={role}>
          <h5>{role === 'trainer' ? t('Trainer signature') : t('Operator signature')}</h5>
          <SignatureEvidence signature={{ name: pair[role].name, ink: pair[role].ink ?? [] }} />
        </section>
      ))}
    </div>
  );
}

export function SignTogether({
  value,
  change,
  employee,
}: {
  value: Pair;
  change: (next: Pair) => void;
  employee: string;
}) {
  const t = useUiText();
  return (
    <div className="lean-stack tight">
      <p>
        {t(
          'Review the work and evidence together. Each signer types their own name and may draw a signature. Companion records the supervising account and time separately.',
        )}
      </p>
      <SignTraining
        witnessed
        value={value.trainer}
        label={t('Trainer signature')}
        change={(trainer) => change({ ...value, trainer })}
      />
      <SignTraining
        witnessed
        value={value.operator}
        label={t('Operator signature ·') + ' ' + employee}
        change={(operator) => change({ ...value, operator })}
      />
      <small>
        {t('Changing the assessment clears both signatures. Sign again after any correction.')}
      </small>
    </div>
  );
}
