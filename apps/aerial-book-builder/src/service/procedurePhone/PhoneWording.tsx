import { useId, useRef, useState } from 'react';
import type { ProcedureStep, SopCaptureScope } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { useModel } from '../procedureAi/useModel';
import { ModelAction } from '../procedureAi/ModelAction';
import { wordingLabel } from '../procedureWriting/writing';
import { eligible, phoneAlternatives, type Wording } from './wording';
import type { Packet } from './usePhone';

// One capability check for the whole transfer. Only the explicitly selected
// row goes to the local writer. Its output stays in the short-lived preview.
export function usePhoneWording(
  packet: Packet | undefined,
  scope: SopCaptureScope | undefined,
  target: ProcedureStep | undefined,
  update: (index: number, value: Wording) => void,
) {
  const t = useUiText();
  const name = useId();
  const requested = useRef(-1);
  const [active, select] = useState(-1);
  const rows = packet?.rows;
  const ready = scope && rows?.some((row) => eligible(scope, row, target));
  const { action } = useModel(
    { kind: 'polish', language: scope?.language ?? 'en' },
    ready ? scope : undefined,
    ready ? '' : 'Review critical steps, warnings and conditions by hand.',
    async (model, signal) => {
      const index = requested.current;
      if (!scope || !rows) throw Error();
      const result = await phoneAlternatives(model, signal, scope, rows, index, target);
      signal.throwIfAborted();
      update(index, result);
      return true;
    },
  );

  function controls(index: number) {
    const row = rows?.[index];
    if (!scope || !row || !eligible(scope, row, target)) return null;
    const entry = packet?.edits?.[index];
    if (entry)
      return (
        <fieldset className="lean-stack tight">
          <legend>{t('Choose wording')}</legend>
          {[{ label: 'Keep my words', text: '' }, ...entry.options].map(({ label, text }, i) => (
            <label className="lean-check" key={label}>
              <input
                type="radio"
                name={name + '-' + index}
                checked={entry.choice === i}
                onChange={() => update(index, { ...entry, choice: i })}
              />
              <span>
                <b>{wordingLabel(label, t)}</b>
                {i > 0 && (
                  <span dir="auto" className="studio-phrasing">
                    {text}
                  </span>
                )}
              </span>
            </label>
          ))}
        </fieldset>
      );
    if (action.reason || (action.busy && active !== index)) return null;
    return (
      <ModelAction
        action={{
          ...action,
          error: active === index ? action.error : undefined,
          run: () => {
            requested.current = index;
            select(index);
            action.run();
          },
        }}
        label={t('Polish dictated words with on-device AI')}
        detail={t('Review three alternatives before adding your words.')}
      />
    );
  }
  return { busy: action.busy, controls };
}
