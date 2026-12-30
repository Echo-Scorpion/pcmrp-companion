// Collapse only shop codes. Initials elsewhere in a sentence stay separate.
// Longer codes go first so S O P cannot start a sales-order search.
const codes = ['bom', 'ecn', 'mrp', 'rfq', 'sop', 'uom', 'wip', 'po', 'wo', 'so', 'ea', 'ft', 'qr'];
const spaced = new RegExp(
  '\\b(?:' + codes.map((code) => [...code].join('[\\s./-]+')).join('|') + ')\\b',
  'g',
);

export function searchText(text: string) {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\u0300-\u036f'’]/g, '')
    .replace(spaced, (code) => {
      const word = code.replace(/[^a-z]/g, '');
      return word === 'so' ? 'sales order' : word;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

export function searchKey(text: string) {
  return searchText(text)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
