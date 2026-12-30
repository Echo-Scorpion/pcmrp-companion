import { Buffer } from 'node:buffer';

// Two independent pages exercise actual PDF decoding and page navigation.
export function drawing() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    ...[5, 6].map(
      (id) =>
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 90] /Resources << >> /Contents ' +
        id +
        ' 0 R >>',
    ),
    ...[10, 70].map((x) => {
      const ink = '2 w ' + x + ' 10 80 70 re S\n';
      return '<< /Length ' + ink.length + ' >>\nstream\n' + ink + 'endstream';
    }),
  ];
  let pdf = '%PDF-1.4\n';
  const entries = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += index + 1 + ' 0 obj\n' + object + '\nendobj\n';
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const xref = pdf.length;
  return Buffer.from(
    pdf +
      'xref\n0 7\n0000000000 65535 f \n' +
      entries.join('') +
      'trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n' +
      xref +
      '\n%%EOF\n',
  );
}
