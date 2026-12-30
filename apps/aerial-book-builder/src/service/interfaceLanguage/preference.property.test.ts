import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { localeCodes, type InterfaceLocale } from '../../localization/locales';
import { MemoryStorage } from '../../pilot/testFixtures';
import type { PersonalSettings, UserAccessResponse } from '../generated/types.gen';
import type { MenuMode } from '../menuDefault';
import { MenuLayoutSettings } from '../MenuLayoutSettings';
import { draftLanguages, languagePreference } from '../procedureLanguage/languageChoice';
import { uiText } from './index';
import { InterfaceLanguageChoice, InterfaceLanguageFrame } from './InterfaceLanguageFrame';
import { confirmLanguage, languageProfile, languageRequest, readChoice, writeChoice } from './preference';

const contexts = [
  { instance_id: '11111111-1111-4111-8111-111111111111', actor_sid: 'S-1-5-21-1-2-3-4' },
  { instance_id: '11111111-1111-4111-8111-111111111111', actor_sid: 'S-1-5-21-1-2-3-5' },
  { instance_id: '22222222-2222-4222-8222-222222222222', actor_sid: 'S-1-5-21-1-2-3-4' },
];
const profile = (context: (typeof contexts)[number]) => context.instance_id + '/' + context.actor_sid;
const modes: MenuMode[] = ['service', 'practice', 'preview'];
const empty: PersonalSettings = { default_menu: null, menu_revision: null };

function signed(code: InterfaceLocale): UserAccessResponse {
  return {
    context: contexts[0],
    contract: 'companion-v1',
    role: 'Operator',
    permissions: {
      assign_part_types: false,
      manage_part_types: false,
      manage_users: false,
      submit_suggestions: false,
    },
    personal_settings: {
      ...empty,
      language_available: true,
      supports_additional_languages: true,
      language_revision: '3',
      interface_language: code === 'es' ? 'es' : 'en',
      ...(code !== 'es' && code !== 'en' && { interface_locale: code }),
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('isolates interface and reading language after each local write, switch and clear', () => {
  const storage = new MemoryStorage();
  vi.stubGlobal('localStorage', storage);
  const slots = contexts.flatMap((context) => modes.map((mode) => ({ context, mode })));
  const expected = new Map<(typeof slots)[number], InterfaceLocale>();
  for (const selected of localeCodes)
    for (const active of slots) {
      const { context, mode } = active;
      const settings = languageProfile(profile(context), mode, { context });
      const instruction = languagePreference({ context, valid: () => true }, mode);
      expect(instruction.save('fr-CA')).toBe(true);
      expect(writeChoice(settings, selected)).toBe(true);
      expected.set(active, selected);
      for (const other of slots) {
        const { context: owner, mode: workspace } = other;
        const reopened = languageProfile(profile(owner), workspace, { context: owner });
        expect(readChoice(reopened)).toBe(expected.get(other) ?? 'en');
        const reader = languagePreference({ context: owner, valid: () => true }, workspace);
        expect(reader.read()).toBe(active === other ? 'fr-CA' : undefined);
      }
      expect(instruction.save(undefined)).toBe(true);
      expect(readChoice(settings)).toBe(selected);
    }
  const before = new Map(storage.values);
  for (const context of contexts.slice(1)) {
    const stale = languageProfile(profile(context), 'service', signed('ar'));
    expect(readChoice(stale)).toBe('en');
    expect(writeChoice(stale, 'es')).toBe(false);
    expect(() => languageRequest(stale, 'es')).toThrow();
  }
  expect(storage.values).toEqual(before);
});

it('binds language writes to server capability, employee and the exact successor revision', () => {
  const context = contexts[0];
  const next = [
    [null, '1'],
    ['1', '2'],
    ['9', '10'],
    ['9007199254740992', '9007199254740993'],
    ['9223372036854775806', '9223372036854775807'],
  ] as const;
  for (const [revision, successor] of next)
    for (const expanded of [false, true]) {
      const target = languageProfile(profile(context), 'service', {
        context,
        personal_settings: {
          ...empty,
          language_available: true,
          interface_language: revision ? 'es' : null,
          language_revision: revision,
          ...(expanded && { supports_additional_languages: true }),
        },
      });
      for (const code of localeCodes) {
        if (!expanded && code !== 'en' && code !== 'es') {
          expect(() => languageRequest(target, code)).toThrow();
          continue;
        }
        const request = languageRequest(target, code);
        expect(request.body).toEqual({ expected_context: context, expected_revision: revision, language: code });
        const receipt = { context, revision: successor, contract: 'companion-v1' };
        expect(confirmLanguage(request, receipt)).toBe(true);
        for (const old of [revision ?? '0', '0' + successor, '11', '9223372036854775808'])
          expect(confirmLanguage(request, { ...receipt, revision: old })).toBe(false);
        for (const other of contexts.slice(1))
          expect(confirmLanguage(request, { ...receipt, context: other })).toBe(false);
        expect(confirmLanguage(request, { ...receipt, contract: 'other' })).toBe(false);
      }
    }
});

it('renders the signed locale in both pickers without adopting workstation text or changing reading direction elsewhere', () => {
  const storage = { getItem: vi.fn(() => 'es'), setItem: vi.fn() };
  vi.stubGlobal('localStorage', storage);
  for (const code of localeCodes) {
    const access = signed(code);
    const target = languageProfile(profile(access.context), 'service', access);
    expect(readChoice(target)).toBe(code);
    expect(writeChoice(target, 'en')).toBe(false);
    for (const compact of [false, true]) {
      const view = renderToStaticMarkup(createElement(InterfaceLanguageFrame, {
        profile: profile(access.context),
        mode: 'service',
        access,
        refresh: async () => {},
        children: createElement(InterfaceLanguageChoice, { compact }),
      }));
      const options = [...view.matchAll(/<option\b([^>]*)>/g)].map((match) => match[1]);
      const values = options.map((option) => option.match(/\bvalue="([^"]*)"/)?.[1]);
      expect(values).toEqual(localeCodes);
      const selected = options.filter((option) => option.includes('selected='));
      expect(selected).toHaveLength(1);
      expect(selected[0]).toContain('value="' + code + '"');
      const wrapper = view.slice(0, view.indexOf('>'));
      expect(wrapper).toContain('lang="' + code + '"');
      expect(wrapper).toContain('dir="' + (code === 'ar' ? 'rtl' : 'ltr') + '"');
      expect(view).not.toContain(access.context.actor_sid);
      if (!compact && (code === 'en' || code === 'es'))
        expect(view).toContain(code === 'en' ? 'Saved for your account.' : 'Guardado para su cuenta.');
    }
  }
  expect(storage.getItem).not.toHaveBeenCalled();
  expect(storage.setItem).not.toHaveBeenCalled();
});

it('distinguishes collapsed, left and top layouts in Settings and gates every local control together', () => {
  for (const language of ['en', 'es'] as const)
    for (const layout of [null, 'side', 'compact', 'top'] as const)
      for (const identified of [false, true])
        for (const temporary of [false, true]) {
          const navigation = { layout, identified, temporary, inherited: false, personal: undefined, choose: vi.fn() };
          const view = renderToStaticMarkup(createElement(InterfaceLanguageFrame, {
            profile: profile(contexts[0]),
            mode: 'service',
            access: signed(language),
            refresh: async () => {},
            children: createElement(MenuLayoutSettings, { navigation }),
          }));
          const boxes = [...view.matchAll(/<input\b([^>]*)>/g)].map((match) => match[1]);
          expect(boxes).toHaveLength(layout === 'top' ? 1 : 2);
          expect(boxes[0].includes('checked=')).toBe(layout === 'top');
          if (layout !== 'top') expect(boxes[1].includes('checked=')).toBe(layout === 'compact');
          for (const box of boxes) expect(box.includes('disabled=')).toBe(!identified || !layout);
          expect(view).toContain(language === 'en' ? 'Use Top Menus' : 'Usar menús superiores');
          for (const key of ['Ctrl+K', 'Ctrl+Shift+K', 'F1']) expect(view).toContain(key);
          expect(navigation.choose).not.toHaveBeenCalled();
        }
});

it('marks only later duplicate language choices while preserving exact regional codes in both interfaces', () => {
  const choices = ['en', 'es', 'es-MX', 'fr-CA', 'fil'];
  for (const source of choices)
    for (const first of choices)
      for (const second of choices) {
        const values = [source, first, second];
        for (const ui of ['en', 'es'] as const) {
          const rows = draftLanguages(source, [first, second], uiText(ui));
          expect(rows.map((row) => row.value)).toEqual(values);
          for (const [i, row] of rows.entries()) {
            const duplicate = values.indexOf(row.value) !== i;
            expect(row.problem !== null).toBe(duplicate);
            if (duplicate) expect(row.problem).toContain(ui === 'es' ? 'Elija otro idioma.' : 'Choose a different language.');
            for (const choice of choices)
              expect(row.used.includes(choice)).toBe(values.some((value, j) => j !== i && choice === value));
          }
        }
      }
});
