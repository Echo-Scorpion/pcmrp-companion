import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { sidecarCall } from '../hooks/useSidecar';
import type { PrintRequest } from './reportPrintProtocol';
import {
  checkOutput,
  readCapabilities,
  type Paper,
  type PrinterCapabilities,
} from './printerCapabilities';

type Results = Map<string, PrinterCapabilities | null>;

async function capabilities(name: string) {
  try {
    const value = await sidecarCall('service.report.print.capabilities', {
      printer_name: name,
    });
    return readCapabilities(value, name);
  } catch {
    return null;
  }
}

export function usePrinterChecks(names: string[], refresh: number) {
  // A workstation may use the same queue for every document. Check it once
  // and serialize distinct driver queries through the bounded print worker.
  const key = JSON.stringify([...new Set(names.filter(Boolean))].sort());
  const request = useMemo(() => ({ key, refresh }), [key, refresh]);
  const [result, setResult] = useState<{ request: typeof request; values: Results }>();
  useEffect(() => {
    const names: string[] = JSON.parse(request.key);
    if (!names.length) return;
    let cancelled = false;
    const values: Results = new Map();
    async function load() {
      for (const name of names) {
        values.set(name, await capabilities(name));
        if (cancelled) return;
        setResult({ request, values: new Map(values) });
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [request]);
  return result?.request === request ? result.values : undefined;
}

export function usePrintOutputCheck(
  printerName: string,
  copies: string,
  staple: PrintRequest['staple'],
  preferredPaper?: Paper,
) {
  const [paper, setPaper] = useState(preferredPaper);
  const [attempt, setAttempt] = useState(0);
  const [approval, setApproval] = useState<{ result: Results | undefined; key: string }>();
  const needed = !!printerName && (!!paper || staple !== 'None' || Number(copies) > 1);
  const initial = usePrinterChecks(needed ? [printerName] : [], attempt);
  const [latest, setLatest] = useState<{ initial: Results; values: Results }>();
  const result = latest && latest.initial === initial ? latest.values : initial;
  const active = useRef<AbortController | null>(null);
  const [verifying, setVerifying] = useState(false);
  const request = {
    printerName,
    copies: Number(copies),
    staple: staple === 'None' ? undefined : staple,
    paper,
  };
  const key = JSON.stringify(request);
  const check = checkOutput(request, result?.get(printerName));
  const confirmed = approval?.key === key && approval.result === result;
  const allowed =
    !verifying && (!needed || check.kind === 'ready' || (check.kind === 'unknown' && confirmed));
  useLayoutEffect(() => () => active.current?.abort(), [key, result, confirmed]);

  // Recheck before a new request or a confirmed resend that may still be admitted.
  // A status check or a resume of an admitted group makes no new print request.
  async function beforeSubmit() {
    if (!allowed || active.current) return false;
    if (!needed) return true;
    if (!initial) return false;
    const guard = new AbortController();
    active.current = guard;
    setVerifying(true);
    try {
      const current = await capabilities(printerName);
      if (guard.signal.aborted) return false;
      const next = checkOutput(request, current);
      if (next.kind === 'ready') return true;
      if (
        next.kind === 'unknown' &&
        confirmed &&
        JSON.stringify(current) === JSON.stringify(result?.get(printerName))
      )
        return true;
      setLatest({ initial, values: new Map([[printerName, current]]) });
      setApproval(undefined);
      return false;
    } finally {
      active.current = null;
      setVerifying(false);
    }
  }
  return {
    paper,
    setPaper,
    preferredPaper,
    needed,
    check,
    confirmed,
    allowed,
    verifying,
    beforeSubmit,
    confirm: (yes: boolean) => setApproval(yes ? { result, key } : undefined),
    refresh: () => setAttempt((value) => value + 1),
  };
}
