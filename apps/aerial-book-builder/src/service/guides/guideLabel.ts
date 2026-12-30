import { spanish, type UiKey, type UiText } from '../interfaceLanguage';

// Only application-defined page and path names belong here. Search strings,
// instructions, chapter names and personal notes are never translation keys.
// A path filtered by permissions can use several page names as its title.
function isLabel(title: string): title is UiKey {
  return Object.hasOwn(spanish, title);
}

export function guideLabel(t: UiText, title: string) {
  return title
    .split(' · ')
    .map((name) => (isLabel(name) ? t(name) : name))
    .join(' · ');
}
