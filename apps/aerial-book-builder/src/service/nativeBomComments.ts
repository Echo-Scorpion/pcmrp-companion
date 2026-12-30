import type { EngineeringBom } from './engineeringBomClient';

export type NativeCommentSource = NonNullable<EngineeringBom['source_routing']>;
export type RoutingEdit = NonNullable<NonNullable<EngineeringBom['draft']>['routing_edit']>;

export const nativeCommentLines = 20;
export const nativeCommentWidth = 78;

export function isNativeCommentSlots(values: string[]): values is RoutingEdit['slots'] {
  return values.length === nativeCommentLines;
}

export function officialSlots(
  source: NativeCommentSource | null | undefined,
): string[] | undefined {
  if (source?.state !== 'available' || !source.fingerprint || source.records.length > 1)
    return undefined;
  if (!source.records.length) return Array<string>(nativeCommentLines).fill('');
  return source.records[0].length === nativeCommentLines ? source.records[0] : undefined;
}

export function sameCommentSlots(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export function proposeComments(source: NativeCommentSource, values: string[]): RoutingEdit | null {
  const current = officialSlots(source);
  if (!current || !source.fingerprint || !isNativeCommentSlots(values))
    throw new Error('Reopen the current pc/MRP BOM comments before editing them.');
  return sameCommentSlots(current, values)
    ? null
    : { expected_fingerprint: source.fingerprint, slots: values };
}

export function changedRoutingEdit(original: RoutingEdit | null, current: RoutingEdit | null) {
  if (original === current) return undefined;
  if (
    original &&
    current &&
    original.expected_fingerprint === current.expected_fingerprint &&
    sameCommentSlots(original.slots, current.slots)
  )
    return undefined;
  return current;
}

export function commentLineError(value: string): string | undefined {
  if (value.length > nativeCommentWidth) return 'Use up to 78 characters on this line.';
  if (
    [...value].some((char) => {
      const code = char.codePointAt(0)!;
      return !(
        (code >= 32 && code <= 126) ||
        (code >= 160 && code <= 255) ||
        '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'.includes(char)
      );
    })
  )
    return 'Use printable characters supported by Windows-1252.';
}

/** Empty trailing native fields do not need blank paragraphs in the editor. */
export function commentText(slots: readonly string[]): string {
  let end = slots.length;
  while (end && slots[end - 1] === '') end--;
  return slots.slice(0, end).join('\n');
}

export function encodeCommentText(text: string): { slots: string[]; error?: string } {
  const slots: string[] = [];
  for (let line of text.replace(/\r\n?/g, '\n').split('\n')) {
    while (line.length > nativeCommentWidth) {
      const space = line.lastIndexOf(' ', nativeCommentWidth);
      const at = space > 0 ? space : nativeCommentWidth;
      slots.push(line.slice(0, at).replace(/ +$/, ''));
      line = line.slice(at + (space > 0 ? 1 : 0));
    }
    slots.push(line.replace(/ +$/, ''));
  }
  if (slots.length > nativeCommentLines)
    return {
      slots,
      error: 'This comment exceeds the 20 lines pc/MRP can store. Shorten it before saving.',
    };
  const invalid = slots.findIndex((value) => commentLineError(value));
  if (invalid >= 0)
    return { slots, error: 'Line ' + (invalid + 1) + '. ' + commentLineError(slots[invalid]) };
  while (slots.length < nativeCommentLines) slots.push('');
  return { slots };
}
