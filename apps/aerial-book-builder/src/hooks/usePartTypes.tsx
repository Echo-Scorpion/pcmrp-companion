import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  useMemo,
  type ReactNode,
} from 'react';
import { sidecarCall } from './useSidecar';
import type { PartType } from '../types';

interface PartTypesContextValue {
  partTypes: PartType[];
  loading: boolean;
  refetch: () => void;
}

const PartTypesContext = createContext<PartTypesContextValue | null>(null);

export function usePartTypes(): PartTypesContextValue {
  const ctx = useContext(PartTypesContext);
  if (!ctx) throw new Error('usePartTypes must be used within PartTypesProvider');
  return ctx;
}

export function PartTypesProvider({ children }: { children: ReactNode }) {
  const [partTypes, setPartTypes] = useState<PartType[]>([]);
  const [loading, setLoading] = useState(true);

  // Requests can finish in reverse order after several consecutive type edits.
  const activeRequest = useRef<symbol | null>(null);
  const refetch = useCallback(() => {
    const request = Symbol('part type request');
    activeRequest.current = request;
    sidecarCall<PartType[]>('list_part_types')
      .then((types) => {
        if (request === activeRequest.current) setPartTypes(types);
      })
      .catch(() => {})
      .finally(() => {
        if (request === activeRequest.current) setLoading(false);
      });
  }, []);

  useEffect(() => {
    refetch();
    const handler = () => refetch();
    window.addEventListener('part-types-changed', handler);
    return () => {
      activeRequest.current = null;
      window.removeEventListener('part-types-changed', handler);
    };
  }, [refetch]);

  const value = useMemo(() => ({ partTypes, loading, refetch }), [partTypes, loading, refetch]);

  return <PartTypesContext value={value}>{children}</PartTypesContext>;
}
