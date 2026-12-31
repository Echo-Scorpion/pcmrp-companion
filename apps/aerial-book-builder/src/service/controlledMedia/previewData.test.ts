import { describe, expect, it } from 'vitest';
import { acceptedTypes, documentType, sheetMime } from './formats';
import { cellColumn, delimited, columnName } from './previewData';

describe('Approved file types and bounded previews', () => {
  it('honors the destination filter even if the Windows association supplies another type', () => {
    expect(documentType(new File(['a,b'], 'line.CSV', { type: 'application/vnd.ms-excel' }))).toBe(
      'text/csv',
    );
    expect(documentType(new File(['a,b'], 'line.xlsm', { type: sheetMime }))).toBeUndefined();
    expect(acceptedTypes('.xlsx, text/csv')).toEqual([sheetMime, 'text/csv']);
    expect(acceptedTypes('image/*,.jpeg')).toEqual(['image/png', 'image/jpeg']);
    expect(acceptedTypes('.pcmrpcap,.exe')).toEqual([]);
  });
  it('limits sparse ranges and treats content as data', () => {
    expect(cellColumn('AC12')).toBe(28);
    expect(columnName(28)).toBe('AC');
    expect(cellColumn('XFD1048576')).toBe(-1);
    expect(delimited('name,amount\r\n"bracket, long",=1+1').rows).toEqual([
      ['name', 'amount'],
      ['bracket, long', '=1+1'],
    ]);
    const sample = delimited(Array.from({ length: 1000 }, (_, i) => 'a\t' + i).join('\n'));
    expect(sample.rows).toHaveLength(200);
    expect(sample.limited).toBe(true);
  });
});
