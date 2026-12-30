import { useUiText } from './interfaceLanguage';
import { createContext, useContext, type ReactNode } from 'react';
import { Moon, Sun } from 'lucide-react';
import { useLeanDraft } from './leanDrafts';

const Colors = createContext({ light: false, toggle: () => {} });

export function SopColors({ children }: { children: ReactNode }) {
  const [light, change] = useLeanDraft(['sop-light'], false);
  return (
    <Colors.Provider value={{ light, toggle: () => change(!light) }}>
      <div data-sop-colors={light ? 'light' : 'dark'}>{children}</div>
    </Colors.Provider>
  );
}

export function SopColorButton() {
  const t = useUiText();
  const { light, toggle } = useContext(Colors);
  const label = light ? t('Use dark colors in Procedures') : t('Use light colors in Procedures');
  return (
    <button type="button" onClick={toggle} aria-label={label} title={label}>
      {light ? <Moon size={16} /> : <Sun size={16} />}
    </button>
  );
}
