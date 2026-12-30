import type { CSSProperties } from 'react';
import type { SopCards, SopPaper } from './generated/types.gen';

export const printColours = {
  navy: '#143955',
  teal: '#135d59',
  graphite: '#333c42',
  burgundy: '#792d3b',
};

export type Ink = 'black' | 'white';

export function colour(value: string | undefined | null, fallback: string) {
  return value && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
}

// Compare black and white against the actual background, including bright safety colours.
function luminance(background: string) {
  const linear = (start: number) => {
    const s = parseInt(background.slice(start, start + 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return linear(1) * 0.2126 + linear(3) * 0.7152 + linear(5) * 0.0722;
}

export function ink(background: string, requested?: Ink | null): Ink {
  const light = luminance(background);
  const black = (light + 0.05) / 0.05;
  const white = 1.05 / (light + 0.05);
  if (requested === 'black' && black >= 4.5) return requested;
  if (requested === 'white' && white >= 4.5) return requested;
  return black >= white ? 'black' : 'white';
}

export function pageColours(paper?: SopPaper | null) {
  const base = printColours[paper?.colour ?? 'navy'];
  const header = colour(paper?.header_colour, base);
  const footer = colour(paper?.footer_colour, header);
  return {
    header,
    footer,
    border: colour(paper?.border_colour, header),
    headerText: ink(header, paper?.header_text),
    footerText: ink(footer, paper?.footer_text),
  };
}

function readableText(background: string, requested?: string | null) {
  const fallback = ink(background) === 'black' ? '#000000' : '#ffffff';
  const candidate = colour(requested, fallback);
  const a = luminance(background);
  const b = luminance(candidate);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5 ? candidate : fallback;
}

export function cardFace(cards: SopCards | undefined | null, passed: boolean) {
  const background = passed
    ? colour(cards?.passed_colour, '#08623c')
    : colour(cards?.pending_colour, '#a72424');
  const text = passed ? cards?.passed_text : cards?.pending_text;
  return {
    background,
    text: readableText(background, text),
    label: passed ? cards?.passed_label || 'DONE' : cards?.pending_label || 'TO DO',
    cue: passed ? 'Passed' : 'Pending or failed',
  };
}

export function customColours(paper?: SopPaper | null) {
  return !!(
    paper?.header_colour ||
    paper?.footer_colour ||
    paper?.border_colour ||
    paper?.header_text ||
    paper?.footer_text
  );
}

export function paperFinish(paper: SopPaper) {
  if (!customColours(paper)) return paper.colour ?? 'navy';
  const { header, headerText, footer, footerText, border } = pageColours(paper);
  return `Header ${header} with ${headerText} text · Footer ${footer} with ${footerText} text · Border ${border}`;
}

export function pageStyle(paper?: SopPaper | null): CSSProperties | undefined {
  if (!customColours(paper)) return undefined;
  const colors = pageColours(paper);
  return {
    '--sop-header': colors.header,
    '--sop-header-text': colors.headerText,
    '--sop-footer': colors.footer,
    '--sop-footer-text': colors.footerText,
    '--sop-border': colors.border,
  } as CSSProperties;
}
