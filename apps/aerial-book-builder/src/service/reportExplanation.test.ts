import { expect, it } from 'vitest';
import { tableJob } from './reportTestFixtures';
import { reportExplanation } from './reportExplanation';
import type { ReportExplanation } from './generated/types.gen';

const job = tableJob();
const row = job.table!.items[0];
const detail: ReportExplanation = {
  part_number: 'COMP',
  unassigned_required: '0.7',
  unassigned_to_make: '1',
  allocated_elsewhere: '3',
  contributions: [
    { sales_order: 'SO1', required: '2.1', to_make: '2.8' },
    { sales_order: 'SO2', required: '0.2', to_make: '0.2' },
  ],
  material_starts: '2',
  materials: [
    {
      part_number: 'CLIP',
      required: '8',
      on_hand: '4',
      supports: '2',
      limiting: true,
      receipts: [
        {
          supply_id: 'pcmrp-po-line:42:1',
          quantity: '4',
          available_date: '2026-12-31',
          timing: 'after_need',
        },
      ],
    },
  ],
};
const scope = ['SO1', 'SO2'];
it('accepts the decimal split for exactly this retained row or a legacy missing explanation', () => {
  expect(reportExplanation({ ...job, explanation: detail }, job, row, scope)).toEqual(detail);
  expect(reportExplanation(job, job, row, scope)).toBeNull();
});
it.each([
  { ...job, explanation: detail, job_id: '2'.repeat(32) },
  { ...job, explanation: { ...detail, part_number: 'OTHER' } },
  { ...job, explanation: { ...detail, unassigned_to_make: '0' } },
  { ...job, explanation: { ...detail, unassigned_required: 'not known' } },
  { ...job, explanation: { ...detail, material_starts: '6' } },
  {
    ...job,
    explanation: {
      ...detail,
      contributions: [
        ...detail.contributions,
        { sales_order: 'OTHER', required: '0', to_make: '0' },
      ],
    },
  },
  { ...job, explanation: { ...detail, materials: [{ ...detail.materials[0], supports: '1' }] } },
])('rejects unrelated, non-reconciling or impossible detail %#', (reply) => {
  expect(() => reportExplanation(reply, job, row, scope)).toThrow();
});
