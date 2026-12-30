import { describe, expect, it } from 'vitest';
import { canFollow, assignmentScope, destinationProps, type CompanyLink } from './companyLinks';

describe('work links never authorize other systems', () => {
  it('requires access to the destination and the originating system, including on Back', () => {
    const handoff: CompanyLink = {
      from: 'dispatch',
      target: { page: 'picking', jobId: 'WO-0000000000000001' },
    };
    expect(canFollow(handoff, ['dispatch', 'picking'])).toBe(true);
    expect(canFollow(handoff, ['dispatch'])).toBe(false);
    expect(canFollow(handoff, ['picking'])).toBe(false);
    expect(canFollow({ target: { page: 'kanban', partNumber: 'ARM/35' } }, ['kanban'])).toBe(true);
  });
  it('keeps an operation and serial with the released BOM, without inventing an omitted serial', () => {
    const source = {
      part_number: 'ARM/35',
      revision: 'R2',
      demand: { serial: 'ONE', sales_order: 'SO1' },
    };
    const job = 'WO-0000000000000001';
    const first = assignmentScope(job, source, 1, 'Finish');
    const second = assignmentScope(job, source, 2, 'Finish');
    expect(first).toEqual({
      part: 'ARM/35',
      bom_revision: 'R2',
      job,
      order_number: 'SO1',
      operation: '1 · Finish',
      serial: 'ONE',
    });
    expect(first.operation).not.toBe(second.operation);
    expect(
      assignmentScope(job, { ...source, demand: { serial: null, sales_order: null } }, 1, 'Finish'),
    ).not.toHaveProperty('serial');
  });
  it('keeps long or repeated operation names distinct without truncating a form assignment', () => {
    const source = {
      part_number: '750',
      revision: 'R4',
      demand: { serial: 'S1', sales_order: '01' },
    };
    const job = 'WO-0000000000000001';
    expect(assignmentScope(job, source, 3, 'X'.repeat(116)).operation).toBe(
      '3 · ' + 'X'.repeat(116),
    );
    const name = 'Finish '.repeat(36);
    expect(assignmentScope(job, source, 3, name)).toMatchObject({
      job,
      serial: 'S1',
      operation: 'Operation 3',
    });
    expect(assignmentScope(job, source, 13, name)).toMatchObject({
      job,
      serial: 'S1',
      operation: 'Operation 13',
    });
  });

  it('restores only a matching target and distinguishes an issued revision from the current revision', () => {
    const target = {
      page: 'documents' as const,
      target: { part: '600' },
      initialSelection: { link_id: 'issued-1' },
    };
    expect(destinationProps('documents', target)).toEqual({
      target: target.target,
      initialSelection: target.initialSelection,
    });
    expect(destinationProps('forms', target)).toEqual({});
    expect(
      destinationProps('dispatch', { page: 'dispatch', initialJobId: 'WO-0000000000000001' }),
    ).toEqual({ initialJobId: 'WO-0000000000000001' });
  });
});
