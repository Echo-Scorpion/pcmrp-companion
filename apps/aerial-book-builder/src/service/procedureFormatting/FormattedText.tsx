import type { SopTextMark } from '../generated/types.gen';
import { markedParts } from './format';

export function FormattedText({ text, marks }: { text: string; marks?: SopTextMark[] }) {
  if (!marks?.length) return text;
  return markedParts(text, marks).map((part, index) => {
    if (part.style === 'italic') return <em key={index}>{part.text}</em>;
    if (part.style === 'bold') return <strong key={index}>{part.text}</strong>;
    if (part.style === 'both')
      return (
        <strong key={index}>
          <em>{part.text}</em>
        </strong>
      );
    return part.text;
  });
}
