import type { UiText } from '../interfaceLanguage';
import type { SkillsSignatures } from '../generated/types.gen';
import type { SkillsSignature } from '../skillsClient';

export type Pair = { trainer: SkillsSignature; operator: SkillsSignature };
export function blankPair(): Pair {
  return { trainer: { name: '', ink: [] }, operator: { name: '', ink: [] } };
}

export function signingProblem(pair: SkillsSignatures, t: UiText = (key) => key) {
  for (const mark of [pair.trainer, pair.operator]) {
    if (!mark.name.trim()) return t('Ask both the trainer and operator to sign.');
    if (
      mark.ink?.length &&
      !mark.ink.some((line) => new Set(line.map((point) => point.join(','))).size > 1)
    )
      return t('Finish drawing the signature or clear the drawing and use the typed name.');
  }
  if (
    pair.trainer.ink?.length &&
    JSON.stringify(pair.trainer.ink) === JSON.stringify(pair.operator.ink)
  )
    return t('Ask each signer to provide their own mark.');
  return null;
}
