import { useEffect, useState } from 'react';
import type { Authority } from './bomWorkflowShared';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import type { WorkspaceQuery, WorkspaceReadResponse } from './generated/types.gen';

type Query = WorkspaceQuery['query'];
type Result<Q extends Query> = Extract<WorkspaceReadResponse['result'], { action: Q['action'] }>;

// A previous response must never describe a newly selected revision, operation, date or path.
export function useBomReviewRead<Q extends Query>(authority: Authority, query: Q | null) {
  const [attempt, setAttempt] = useState(0);
  const input = query && JSON.stringify(query);
  const [response, setResponse] = useState<{
    input: string;
    attempt: number;
    authority: Authority;
    value?: Result<Q>;
    error?: string;
  }>();
  useEffect(() => {
    if (!input) return;
    const request = new AbortController();
    void readBomWorkspace(authority, JSON.parse(input) as Q, request.signal).then(
      (value) => {
        if (!request.signal.aborted) setResponse({ input, attempt, authority, value });
      },
      (error: unknown) => {
        if (!request.signal.aborted)
          setResponse({
            input,
            attempt,
            authority,
            error: error instanceof Error ? error.message : 'Could not read this review.',
          });
      },
    );
    return () => request.abort();
  }, [authority, input, attempt]);
  const current =
    response &&
    response.input === input &&
    response.attempt === attempt &&
    response.authority === authority
      ? response
      : undefined;
  return {
    data: current?.value,
    error: current?.error,
    loading: !!input && !current,
    refresh: () => setAttempt((n) => n + 1),
  };
}
