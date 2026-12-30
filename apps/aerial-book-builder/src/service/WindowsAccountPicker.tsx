import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { sameContext } from '../lib/remoteProtocol';
import { searchServiceAccounts } from './client';
import type { AccountSearchResponse, ServiceContext } from './generated/types.gen';
import { isQualifiedAccount } from './userAccess';

const limit = 12;

function searchStatus(query: string, data: AccountSearchResponse | null | undefined) {
  if (data === undefined) return 'Finding Windows accounts…';
  if (data === null) return 'Windows account search is unavailable.';
  if (data.has_more) return 'More matches are available. Type a name to narrow the list.';
  if (data.accounts.length) return '';
  if (isQualifiedAccount(query))
    return 'No match returned. You can still save the full account you entered.';
  return query
    ? 'No matching accounts to add on this server.'
    : 'No more Windows accounts to add on this server.';
}

export function WindowsAccountPicker({
  account,
  selected,
  onChange,
  context: { instance_id, actor_sid },
  onAccessLost,
}: {
  account: string;
  selected: boolean;
  onChange: (account: string, sid?: string) => void;
  context: ServiceContext;
  onAccessLost: () => void;
}) {
  const query = account.trim();
  const [result, setResult] = useState<{
    query: string;
    data: AccountSearchResponse | null;
  } | null>(null);
  const [authority, setAuthority] = useState('');
  const [retry, setRetry] = useState(0);
  const choices = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (selected) return;
    const controller = new AbortController();
    async function search() {
      try {
        const { data, response } = await searchServiceAccounts({
          headers: { 'X-PCMRP-Contract': 'companion-v1' },
          body: { query, limit },
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (
          response?.status === 401 ||
          response?.status === 403 ||
          (data && !sameContext(data.context, { actor_sid, instance_id }))
        ) {
          onAccessLost();
          return;
        }
        if (
          response?.status !== 200 ||
          data?.contract !== 'companion-v1' ||
          !data.authority ||
          !Array.isArray(data.accounts) ||
          data.accounts.length > limit ||
          !data.accounts.every((row) => row.sid && isQualifiedAccount(row.account_name))
        )
          throw new Error('Account search unavailable');
        setAuthority(data.authority);
        setResult({ query, data });
      } catch {
        if (!controller.signal.aborted) setResult({ query, data: null });
      }
    }
    const timer = window.setTimeout(() => void search(), query ? 150 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, selected, retry, actor_sid, instance_id, onAccessLost]);

  const response = result?.query === query ? result : null;
  const matches = response?.data?.accounts ?? [];
  function choose(value: string, sid?: string) {
    onChange(value, sid);
    input.current?.focus();
  }

  return (
    <div className="space-y-2">
      <label className="block text-sm" htmlFor="account-search">
        Windows account
      </label>
      <div className="relative">
        <Search
          size={16}
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-3 text-steel"
        />
        <input
          ref={input}
          id="account-search"
          autoFocus
          type="text"
          autoComplete="off"
          maxLength={256}
          placeholder="Search by employee name or username"
          className="block w-full rounded border border-surface-3 bg-rivet p-2 pl-9 text-lift"
          value={account}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && !selected && matches.length) {
              e.preventDefault();
              choices.current?.querySelector('button')?.focus();
            }
          }}
          aria-describedby="account-search-help"
        />
      </div>
      <p className="text-sm text-steel" id="account-search-help">
        {authority ? (
          <>
            Select an employee on <strong>{authority}</strong>
          </>
        ) : (
          'Select a Windows employee'
        )}
        {' or enter a full account, such as DOMAIN\\username.'}
      </p>
      {!selected && (
        <>
          <p role="status" className="text-sm text-steel">
            {searchStatus(query, response?.data)}
          </p>
          {response?.data && !matches.length && (
            <p className="text-sm text-steel">
              Already added? Check the Users list. Otherwise, the employee needs a Windows sign-in
              this server recognizes.
            </p>
          )}
          {matches.length > 0 && (
            <div
              ref={choices}
              role="group"
              aria-label="Matching Windows accounts"
              className="account-matches"
            >
              {matches.map((row, index) => (
                <button
                  key={row.sid}
                  type="button"
                  onClick={() => choose(row.account_name, row.sid)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                      e.preventDefault();
                      const next = index + (e.key === 'ArrowDown' ? 1 : -1);
                      if (next < 0) input.current?.focus();
                      else choices.current?.querySelectorAll('button')[next]?.focus();
                    } else if (e.key === 'Escape') input.current?.focus();
                  }}
                >
                  {row.display_name && <strong>{row.display_name}</strong>}
                  <span>{row.account_name}</span>
                </button>
              ))}
            </div>
          )}
          {response && !response.data && (
            <button
              type="button"
              className="settings-button"
              onClick={() => {
                setResult(null);
                setRetry(retry + 1);
              }}
            >
              Retry search
            </button>
          )}
          {response && !matches.length && authority && query && !/[\\@]/u.test(query) && (
            <button
              type="button"
              className="settings-button"
              onClick={() => choose(authority + '\\' + query)}
            >
              Use {authority}\{query} as the Windows username
            </button>
          )}
        </>
      )}
    </div>
  );
}
