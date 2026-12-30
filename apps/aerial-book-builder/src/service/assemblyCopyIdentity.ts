// The design header stores printable Windows-1252. Validate the value sent to
// the service, including characters that expand when a number is uppercased.
const printable = /^[\x20-\x7e\xa0-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*$/;

export function copyNumberIssue(number: string, taken: boolean) {
  if (!number) return 'Enter a new part number.';
  if (number.length > 31) return 'Use up to 31 characters for the part number.';
  if (!printable.test(number)) return 'Remove unsupported characters from the part number.';
  if (taken) return number + ' is already in this design. Use a different number.';
}

export function copyDescriptionIssue(description: string) {
  const value = description.trim();
  if (!value) return 'Enter a description.';
  if (value.length > 90) return 'Use up to 90 characters for the description.';
  if (!printable.test(value)) return 'Remove unsupported characters from the description.';
}

// Component references are memos. Keep their line breaks and tabs.
export function copyReferenceIssue(reference: string) {
  if (reference.length > 16384) return 'Shorten the reference to 16,384 characters';
  for (const char of reference) {
    if (char === '\0' || (char.charCodeAt(0) > 127 && !printable.test(char)))
      return 'Remove unsupported characters from the reference';
  }
}
