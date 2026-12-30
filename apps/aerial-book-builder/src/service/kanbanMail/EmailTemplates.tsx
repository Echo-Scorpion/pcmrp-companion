import type { KanbanSupplier } from '../kanbanClient';
import { enteredRecipients, toList } from './presets';

type Names =
  | 'Email template'
  | 'Email subject'
  | 'Email message'
  | 'Second email'
  | 'Second email subject'
  | 'Second email message'
  | 'Second CC'
  | 'Second BCC'
  | 'Use up to 8 different addresses in each list, separated by commas.'
  | 'The part, quantity and order reminder stay in the email.';

export function EmailTemplates({
  value,
  change,
  t,
  phone = false,
}: {
  value: KanbanSupplier;
  change: (delta: KanbanSupplier) => void;
  t: (name: Names) => string;
  phone?: boolean;
}) {
  const other = value.second_email ?? { email: '' };
  function setSecond(delta: Partial<typeof other>) {
    change({ second_email: { ...other, ...delta } });
  }
  return (
    <details className={phone ? undefined : 'kb-fold'}>
      <summary>{t('Email template')}</summary>
      <div className={phone ? 'kp-group' : 'lean-fields'}>
        <small className="lean-span">
          {t('The part, quantity and order reminder stay in the email.')}
        </small>
        <label className="lean-span">
          {t('Email subject')}
          <input
            maxLength={255}
            autoComplete="off"
            value={value.subject ?? ''}
            onChange={(e) => change({ subject: e.target.value || undefined })}
          />
        </label>
        <label className="lean-span">
          {t('Email message')}
          <textarea
            rows={3}
            maxLength={1000}
            value={value.message ?? ''}
            onChange={(e) => change({ message: e.target.value || undefined })}
          />
        </label>
        <small className="lean-span">
          {t('Use up to 8 different addresses in each list, separated by commas.')}
        </small>
        <label className="lean-span">
          {t('Second email')}
          <input
            inputMode="email"
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            dir="ltr"
            maxLength={1300}
            value={toList(other, ',')}
            onChange={(e) => setSecond(enteredRecipients(e.target.value))}
          />
        </label>
        {(['cc', 'bcc'] as const).map((field) => (
          <label key={field}>
            {field === 'cc' ? t('Second CC') : t('Second BCC')}
            <input
              inputMode="email"
              autoCapitalize="off"
              autoComplete="off"
              spellCheck={false}
              dir="ltr"
              maxLength={1300}
              value={other[field]?.join(',') ?? ''}
              onChange={(e) => setSecond({ [field]: e.target.value.split(',') })}
            />
          </label>
        ))}
        <label className="lean-span">
          {t('Second email subject')}
          <input
            maxLength={255}
            autoComplete="off"
            value={other.subject ?? ''}
            onChange={(e) => setSecond({ subject: e.target.value || undefined })}
          />
        </label>
        <label className="lean-span">
          {t('Second email message')}
          <textarea
            rows={3}
            maxLength={1000}
            value={other.message ?? ''}
            onChange={(e) => setSecond({ message: e.target.value || undefined })}
          />
        </label>
      </div>
    </details>
  );
}
