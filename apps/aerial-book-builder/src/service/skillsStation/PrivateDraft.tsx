import { useLayoutEffect, useRef, useState } from 'react';
import { Mail, MessageCircle, MessageSquareText, ExternalLink } from 'lucide-react';
import { useUiText } from '../interfaceLanguage';
import { recipientFor, type Channel } from './draft';

const options = [
  ['email', 'Email', Mail],
  ['sms', 'Text message', MessageSquareText],
  ['whatsapp', 'WhatsApp', MessageCircle],
] as const;

type Props = {
  busy: boolean;
  channel?: Channel;
  choose: (channel?: Channel) => void;
  open: (channel: Channel, recipient: string) => void;
};
export function PrivateDraft({ busy, channel, choose, open }: Props) {
  const t = useUiText();
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [contact, edit] = useState('');
  const recipient = channel ? recipientFor(channel, contact) : null;
  useLayoutEffect(() => {
    if (channel) field.current?.focus();
    else trigger.current?.focus();
  }, [channel]);
  function select(next?: Channel) {
    edit('');
    choose(next);
  }
  return (
    <div className="course-share">
      <div className="lean-actions" role="group" aria-label={t('Share privately')}>
        {options.map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            disabled={busy}
            aria-pressed={channel === key}
            onClick={(event) => {
              trigger.current = event.currentTarget;
              select(channel === key ? undefined : key);
            }}
          >
            <Icon size={16} aria-hidden />
            {t(label)}
          </button>
        ))}
      </div>
      {channel && (
        <form
          key={channel}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            if (!busy) select();
          }}
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && recipient) open(channel, recipient);
          }}
        >
          <label>
            {t(channel === 'email' ? 'Email address' : 'Mobile number with country code')}
            <input
              ref={field}
              type={channel === 'email' ? 'email' : 'tel'}
              autoComplete="off"
              spellCheck={false}
              dir="ltr"
              placeholder={channel === 'email' ? 'name@example.com' : '+1 202 555 0172'}
              value={contact}
              maxLength={254}
              disabled={busy}
              aria-invalid={!!contact && !recipient}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
          <small>{t('Check the recipient before sending in your app.')}</small>
          <div className="lean-actions">
            <button type="submit" className="lean-primary" disabled={busy || !recipient}>
              {t('Open draft')} <ExternalLink size={15} aria-hidden />
            </button>
            <button type="button" disabled={busy} onClick={() => select()}>
              {t('Cancel')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
