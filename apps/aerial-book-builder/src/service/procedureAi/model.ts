import type { UiKey } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
export type ModelBlock = UiKey | '';
// Only capability metadata crosses this boundary until the author asks for a draft.
export type Capability =
  | { kind: 'polish' | 'reason' | 'quiz'; language: string }
  | { kind: 'translate'; language: string; target: string };

export type QuizStep = {
  step: number;
  title: string;
  instruction: string;
  expected: string;
  warning: string;
};

export type ModelRequest =
  | { kind: 'polish'; language: string; text: string }
  | { kind: 'reason'; language: string; keyPoints: string; image: Blob }
  | { kind: 'quiz'; language: string; steps: readonly QuizStep[] }
  | { kind: 'translate'; language: string; target: string; texts: readonly string[] };

export type DraftQuestion = { step: number; prompt: string; choices: string[]; correct: number };

// Results are untrusted proposals. Every adapter goes through the same review checks.
export type ModelResult =
  | { kind: 'polish'; options: string[] }
  | { kind: 'reason'; reason: string }
  | { kind: 'quiz'; questions: DraftQuestion[] }
  | { kind: 'translate'; translations: string[] };

export type Availability = 'available' | 'unavailable' | 'downloadable' | 'downloading';

export interface LocalModel {
  readonly label?: string;
  availability(capability: Capability): Promise<Availability>;
  generate(request: ModelRequest, signal: AbortSignal): Promise<ModelResult>;
}

export type Selection =
  | { model: LocalModel; reason: ''; issue?: undefined }
  | { model?: undefined; reason: string; issue: UiFailure };

export async function chooseModel(
  models: readonly LocalModel[],
  capability: Capability,
): Promise<Selection> {
  let missing = false;
  for (const model of models) {
    try {
      const status = await model.availability(capability);
      if (status === 'available') return { model, reason: '' };
      if (status === 'downloadable' || status === 'downloading') missing = true;
    } catch {
      // A blocked or unsupported browser API leaves other approved local options available.
    }
  }
  const issue = modelUnavailable(capability, missing);
  return { reason: issue.message, issue };
}

function modelUnavailable(capability: Capability, missing: boolean) {
  if (capability.kind === 'translate')
    return new UiFailure(
      'The on-device translator for {source} to {target} is unavailable. No ready browser translator or approved offline pack was found. Use an approved reference or enter text by hand.',
      { source: capability.language, target: capability.target },
    );
  if (capability.kind === 'reason')
    return new UiFailure(
      missing
        ? 'The on-device image and text model is not ready. Companion cannot download models.'
        : 'The on-device image and text model is unavailable on this device.',
    );
  return new UiFailure(
    missing
      ? 'The on-device writing model is not ready. Companion cannot download models.'
      : 'The on-device writing model is unavailable on this device.',
  );
}

export const invalidDraft =
  'The result could not be verified for review. Try again or enter it by hand.';

export function plainText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= limit &&
    !/[\p{Cc}\p{Cs}\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]|https?:\/\//iu.test(value)
  );
}

export function englishBlock(language: string): ModelBlock {
  return /^en(?:-[A-Z]{2})?$/.test(language)
    ? ''
    : 'On-device writing review supports English source text only.';
}
