import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ExcelSelectionPanel } from './ExcelSelectionPanel';
import { selectWorkbook } from './excelSelection';

it('offers positions only for included columns and keeps the unit and the value with their headers', () => {
  const choices = { Parts: { columns: [2, 0, 1] } };
  const selection = selectWorkbook(
    {
      name: 'Stock',
      sheets: [
        {
          name: 'Parts',
          columns: ['Part Number', 'Unit', 'Stores', 'Description'],
          rows: [['0001', 'EA', 8, 'Seal']],
        },
      ],
    },
    choices,
  );
  const html = renderToStaticMarkup(
    <ExcelSelectionPanel
      selection={selection}
      choices={choices}
      change={() => {}}
      addTotals={false}
      onTotals={() => {}}
    />,
  );
  expect(html).toContain('Position of Stores');
  expect(html).not.toContain('Position of Description');
  expect(selection.data.sheets[0]).toMatchObject({
    columns: ['Stores', 'Part Number', 'Unit'],
    rows: [[8, '0001', 'EA']],
  });
});
