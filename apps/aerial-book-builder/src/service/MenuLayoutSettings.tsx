import { useId } from 'react';
import { useUiText, type UiKey } from './interfaceLanguage';
import type { NavigationPreference } from './navigationPreference';
import './personalPreferences.css';

function navigationNote({ layout, identified, temporary, inherited }: NavigationPreference): UiKey {
  if (!layout) return 'Checking your sign-in…';
  if (!identified) return 'Connect and sign in to choose your menu layout.';
  if (temporary) return 'Companion can’t save this choice. It applies only to this window.';
  if (inherited)
    return 'This window opened with your saved default. Changes here apply to this computer.';
  return 'Only for your sign-in on this computer.';
}

export function MenuLayoutSettings({ navigation }: { navigation: NavigationPreference }) {
  const t = useUiText();
  const note = useId();
  const hint = useId();
  const disabled = !navigation.identified || !navigation.layout;
  const top = navigation.layout === 'top';
  return (
    <section
      className="settings-type-form settings-personal-layout max-w-xl"
      aria-label={t('My navigation')}
    >
      <div className="flex flex-wrap gap-x-5 font-semibold">
        <label>
          <input
            type="checkbox"
            className="size-4"
            disabled={disabled}
            checked={top}
            onChange={(event) => navigation.choose(event.currentTarget.checked ? 'top' : 'side')}
            aria-describedby={top ? note + ' ' + hint : note}
          />
          {t('Use Top Menus')}
        </label>
        {!top && (
          <label>
            <input
              type="checkbox"
              className="size-4"
              disabled={disabled}
              checked={navigation.layout === 'compact'}
              onChange={(event) =>
                navigation.choose(event.currentTarget.checked ? 'compact' : 'side')
              }
              aria-describedby={note}
            />
            {t('Collapsed left menu')}
          </label>
        )}
      </div>
      <p
        id={note}
        role="status"
        className={navigation.temporary ? 'text-sm text-warning' : 'text-sm text-steel'}
      >
        {t(navigationNote(navigation))}
      </p>
      {top && (
        <p id={hint} className="text-sm text-steel">
          {t('Turn off for the side menu.')}
        </p>
      )}
      <div className="mt-2 space-y-1 text-sm text-steel">
        <p>
          <kbd dir="ltr">Ctrl+K</kbd> {t('finds tasks in either layout.')}
        </p>
        <p>
          <kbd dir="ltr">Ctrl+Shift+K</kbd> {t('opens Quick access.')} <kbd dir="ltr">F1</kbd>{' '}
          {t('opens Help.')}
        </p>
      </div>
    </section>
  );
}
