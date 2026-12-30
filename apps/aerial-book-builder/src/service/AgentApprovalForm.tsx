import type { FormEvent, Ref } from 'react';
import { ShieldCheck } from 'lucide-react';
import { validLocator } from './agentClient';
import { tools, permittedSelection, permittedTool, type AgentScope } from './agentTools';
import type { UserAccessResponse } from './generated/types.gen';

type Props = {
  access: UserAccessResponse;
  busy: boolean;
  replacing: boolean;
  locator: string;
  scopes: AgentScope[];
  codeRef: Ref<HTMLInputElement>;
  setLocator: (value: string) => void;
  setScopes: (value: AgentScope[]) => void;
  begin: (event: FormEvent) => void;
};

export function AgentApprovalForm({
  access,
  busy,
  replacing,
  locator,
  scopes,
  codeRef,
  setLocator,
  setScopes,
  begin,
}: Props) {
  const validCode = validLocator(locator);
  const invalid = !!locator && !validCode;
  const selected = permittedSelection(access, scopes);
  const options = tools.filter(([scope]) => permittedTool(access, scope));
  const hint = !validCode
    ? invalid
      ? 'Check the full process code above.'
      : 'Enter a process code' + (scopes.length ? '.' : ' and choose at least one tool.')
    : !selected
      ? 'Choose at least one available tool.'
      : 'Ready to share ' + scopes.length + (scopes.length === 1 ? ' tool.' : ' tools.');

  return (
    <form onSubmit={begin}>
      <h2>Allow a read-only connection</h2>
      <p id="agent-code-help">
        Start the approved Companion connector in your agent on this computer. Run{' '}
        <code>connection_info</code> and paste its <code>locator</code> here within two minutes.
        Never enter a password.
      </p>
      <label className="agent-code">
        Process code
        <input
          ref={codeRef}
          value={locator}
          onChange={(e) => setLocator(e.target.value.trim().toLowerCase())}
          disabled={busy}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="none"
          placeholder="1234-012345abcdef"
          aria-describedby={invalid ? 'agent-code-help agent-code-error' : 'agent-code-help'}
          aria-invalid={invalid}
        />
      </label>
      {invalid && (
        <p className="agent-warning" id="agent-code-error" aria-live="polite">
          Copy the whole code. It starts with a process number and a dash, followed by 12 digits or
          letters A–F.
        </p>
      )}
      <fieldset disabled={busy}>
        <legend>Choose what this agent may read</legend>
        <p id="agent-permission-count" aria-live="polite" aria-atomic="true">
          Choose up to four. {scopes.length} selected.
          {scopes.length === 4 && options.length > 4 && ' Clear one to choose another.'}
        </p>
        <div className="agent-options">
          {options.map(([scope, title, caption]) => {
            const checked = scopes.includes(scope);
            return (
              <label key={scope}>
                <input
                  type="checkbox"
                  disabled={!checked && scopes.length >= 4}
                  aria-labelledby={'agent-title-' + scope}
                  aria-describedby={'agent-description-' + scope + ' agent-permission-count'}
                  checked={checked}
                  onChange={(e) =>
                    setScopes(
                      e.target.checked
                        ? [...scopes, scope]
                        : scopes.filter((item) => item !== scope),
                    )
                  }
                />
                <span>
                  <strong id={'agent-title-' + scope}>{title}</strong>
                  <span id={'agent-description-' + scope}>{caption}</span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <p id="agent-limits">
        Each tool can read matching records under your sign-in. Your AI provider may keep the
        answers. The connection allows 30 reads in total, up to 10 per minute and 10 rows per
        answer. Leave this page or choose Disconnect to stop.
      </p>
      {replacing && (
        <p className="agent-warning" id="agent-replace">
          Connecting replaces your current approval, including on another device.
        </p>
      )}
      <div className="agent-submit">
        <button
          type="submit"
          disabled={busy || !validCode || !selected}
          aria-describedby={
            replacing ? 'agent-ready agent-limits agent-replace' : 'agent-ready agent-limits'
          }
          className="settings-button agent-allow"
        >
          <ShieldCheck size={16} aria-hidden="true" /> Allow for 10 minutes
        </button>
        <p id="agent-ready" aria-live="polite">
          {busy ? '' : hint}
        </p>
      </div>
    </form>
  );
}
