import type { ProcedureContent, ProcedureTranslation } from '../generated/types.gen';
import type { UiText } from '../interfaceLanguage';
import { checkDraft } from '../procedureLayouts/check';
import type { ContentIssue } from '../procedureWork';

// Keep save validation authoritative. A draft check supplies the existing
// control address only when it belongs to the same section as the failure.
export function correctionFor(draft: ProcedureContent, issue: ContentIssue, t: UiText) {
  return checkDraft(draft, undefined, t).find(({ kind, target }) => {
    if (kind !== 'complete') return false;
    if (issue.translation === undefined)
      return target.language === undefined && target.step === undefined;
    if (issue.translation === -1)
      return target.language === undefined && target.step === issue.step;
    return target.language === issue.translation;
  });
}

type Shortcut = {
  key: string;
  altKey?: boolean;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
};

export function outlineCommand(count: number, at: number, key: Shortcut) {
  if (key.ctrlKey || key.metaKey || key.shiftKey) return;
  if (key.key === 'ArrowUp' || key.key === 'ArrowDown') {
    const to = at + (key.key === 'ArrowUp' ? -1 : 1);
    return { move: !!key.altKey, to: Math.max(0, Math.min(count - 1, to)) };
  }
  if (key.altKey) return;
  if (key.key === 'Home') return { move: false, to: 0 };
  if (key.key === 'End') return { move: false, to: count - 1 };
}

export function hasTranslationText(local: ProcedureTranslation) {
  return (
    !!local.title ||
    local.steps.some(
      (step) =>
        step.title ||
        step.instruction ||
        step.expected ||
        step.warning ||
        step.fields?.some((detail) => detail.label || detail.text) ||
        step.choices?.some(Boolean) ||
        step.captions?.some(Boolean),
    )
  );
}
