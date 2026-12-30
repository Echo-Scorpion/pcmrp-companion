import { useEffect, useRef, useState } from 'react';
import { record } from '../lib/remoteProtocol';
import { isPaper, validStaple, type OutputRequest } from './printerCapabilities';

export const printWorkflows = { book: 'Book', make: 'Report', work_order: 'Work Order' } as const;
export type PrintWorkflow = keyof typeof printWorkflows;
export type PrintPreference = OutputRequest;
export type PrintPreferences = Record<PrintWorkflow, PrintPreference>;
const initial: PrintPreference = { printerName: '', copies: 1 };

export function validCopies(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 99;
}

function mergePreference(base: PrintPreference, value: unknown): PrintPreference {
  if (!record(value)) return { ...base };
  return {
    printerName:
      typeof value.printerName === 'string' && value.printerName.length <= 512
        ? value.printerName
        : base.printerName,
    copies: validCopies(value.copies) ? value.copies : base.copies,
  };
}

function stored(key: string): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(key);
    const value: unknown = raw && JSON.parse(raw);
    return record(value) ? value : {};
  } catch {
    return {};
  }
}

const key = (instanceId: string) => `pcmrp-service:v1:${instanceId}:print-preferences`;

export function readPrintPreferences(instanceId: string): PrintPreferences {
  const saved = stored(key(instanceId));
  const legacy = stored('print-settings');
  const shared = mergePreference(initial, legacy.default ?? legacy);
  const overrides = record(legacy.overrides) ? legacy.overrides : {};
  function preference(workflow: PrintWorkflow) {
    const prior = mergePreference(
      shared,
      record(legacy.default) ? overrides[workflow] : stored(`print-settings-${workflow}`),
    );
    const value = saved[workflow];
    const result = mergePreference(prior, value);
    if (record(value)) {
      if (isPaper(value.paper)) result.paper = value.paper;
      if (validStaple(value.staple, workflow === 'book')) result.staple = value.staple;
    }
    return result;
  }
  return {
    book: preference('book'),
    make: preference('make'),
    work_order: preference('work_order'),
  };
}

export async function savePrintPreferences(
  instanceId: string,
  before: PrintPreferences,
  draft: PrintPreferences,
) {
  const storageKey = key(instanceId);
  return navigator.locks.request(storageKey, () => {
    const current = readPrintPreferences(instanceId);
    for (const id of Object.keys(printWorkflows) as PrintWorkflow[]) {
      if (!changedPrintPreference(before[id], draft[id])) continue;
      if (
        (before[id].staple ||
          draft[id].staple ||
          before[id].paper ||
          draft[id].paper ||
          current[id].paper ||
          current[id].staple) &&
        changedPrintPreference(before[id], current[id])
      )
        throw new Error('Another window changed the printer. Recheck the current options.');
      if (before[id].paper !== draft[id].paper) {
        if (draft[id].paper === undefined) delete current[id].paper;
        else if (isPaper(draft[id].paper)) current[id].paper = draft[id].paper;
        else throw new Error('Invalid paper size.');
      }
      if (before[id].staple !== draft[id].staple) {
        if (draft[id].staple === undefined) delete current[id].staple;
        else if (validStaple(draft[id].staple, id === 'book'))
          current[id].staple = draft[id].staple;
        else throw new Error('Invalid finishing option.');
      }
      if (before[id].printerName !== draft[id].printerName)
        current[id].printerName = draft[id].printerName;
      if (before[id].copies !== draft[id].copies) {
        if (!validCopies(draft[id].copies))
          throw new Error('Copies must be a whole number from 1 to 99.');
        current[id].copies = draft[id].copies;
      }
    }
    localStorage.setItem(storageKey, JSON.stringify(current));
    return current;
  });
}

export function changedPrintPreference(before: PrintPreference, draft: PrintPreference) {
  return (
    before.printerName !== draft.printerName ||
    before.copies !== draft.copies ||
    before.staple !== draft.staple ||
    before.paper !== draft.paper
  );
}

// An open print form owns its choices. A later Settings edit applies to the next form.
export function usePrintFormPreferences(
  instanceId: string,
  workflow: PrintWorkflow,
  queues: string[],
  loadQueues?: () => Promise<unknown>,
) {
  const [saved] = useState(() => readPrintPreferences(instanceId)[workflow]);
  const [selected, setPrinter] = useState(saved.printerName);
  const [copies, setCopies] = useState(String(saved.copies));
  const requested = useRef(false);
  useEffect(() => {
    if (saved.printerName && loadQueues && !requested.current) {
      requested.current = true;
      void loadQueues();
    }
  }, [saved.printerName, loadQueues]);

  return {
    printer: queues.includes(selected) ? selected : '',
    setPrinter,
    copies,
    setCopies,
    paper: saved.paper,
    preferredStaple: saved.staple,
  };
}
