import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PurchaseTimingNotice } from './PurchaseTimingNotice';

it('shows delivery risks once without claiming that covered quantities arrive on time', () => {
  const warning = {
    planning_demand_id: 'demand:1',
    need_by_date: null,
    reason_codes: ['purchase_delivery_date_missing', 'demand_need_date_missing'],
  };
  const html = renderToStaticMarkup(
    createElement(PurchaseTimingNotice, { supply: [{ timing_warnings: [warning, warning] }] }),
  );
  expect(html.match(/Some incoming purchases have no delivery date/g)).toHaveLength(1);
  expect(html).toContain('Some orders have no due date');
  expect(html).toContain('confirm delivery timing separately');
});

it('does not warn when the evidence has no delivery risk, including older responses', () => {
  expect(
    renderToStaticMarkup(
      createElement(PurchaseTimingNotice, { supply: [{}, { timing_warnings: [] }] }),
    ),
  ).toBe('');
});
import { createElement } from 'react';
