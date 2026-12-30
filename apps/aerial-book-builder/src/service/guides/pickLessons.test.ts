import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { createExcessPickFixture } from '../../../tests/e2e/guidePickFixture';
import { PickActions } from '../PickActions';
import { makePickCommand, movementOptions } from '../pickingRows';
import type { PickCommand } from '../generated/types.gen';
import { findGuides, indexGuides } from './guideSearch';
import { guides } from './library';
import { pickCaptions, pickLessons } from './pickLessons';

const lesson = 'return-picked-parts';

it('finds the excess pick lesson with employee language, including without captions', () => {
  for (const captions of [true, false]) {
    const index = indexGuides(guides, { captions });
    for (const question of [
      'I picked too many parts for the job',
      'put back staged parts',
      'return unused material from WIP',
      'overpicked extra clips',
    ])
      expect(findGuides(index, question)[0]?.id, question).toBe(lesson);
  }
  expect(pickLessons.find((entry) => entry.id === lesson)?.page).toBe('picking');
  expect(pickCaptions[lesson].every((text) => text.length > 0 && text.length < 130)).toBe(true);
});

it('returns a staged spare and one of two issued clips against their own open movements', () => {
  const fixture = createExcessPickFixture();
  const source = {
    context: {
      instance_id: '11111111-1111-4111-8111-111111111111',
      actor_sid: 'S-1-5-21-1-2-3-1001',
    },
    generation_id: 'a'.repeat(64),
  };
  const read = () => {
    const body = JSON.stringify({
      expected_context: source.context,
      job_ids: ['WO-0000000000001042'],
    });
    const result = fixture({ path: '/picking/sheet', body }, source);
    if (!('plan' in result)) throw Error('Missing tutorial pick sheet');
    return result;
  };
  const post = (cmd: PickCommand) =>
    fixture(
      {
        path: '/picking/command',
        body: JSON.stringify(cmd),
        commandId: 'tutorial-' + cmd.expected_revision,
      },
      source,
    );
  for (const [action, reference, limit, reason, label] of [
    ['put_back', '2', '1', 'Unused staged clip', 'Put back #2 · 1 EA · Lot L-7'],
    ['return', '3', '2', 'Unused issued clip', 'Return from WIP #3 · 2 EA · Lot L-7'],
  ] as const) {
    const sheet = read();
    const [job] = sheet.plan.jobs;
    const [row] = sheet.plan.rows;
    const html = renderToStaticMarkup(
      createElement(PickActions, { sheet, job, row, disabled: false, onCommit: () => {} }),
    );
    expect(html).toContain(label);
    const option = movementOptions(sheet, job, row).find((item) => item.action === action)!;
    expect(option.limit).toBe(limit);
    expect(() => makePickCommand(sheet, job, row, option, { quantity: '3', reason })).toThrow(
      /no greater/,
    );
    const command = makePickCommand(sheet, job, row, option, { quantity: '1', reason });
    expect(command.move.reference).toBe(reference);
    expect(() => post({ ...command, job_id: 'WO-0000000000009999' })).toThrow();
    expect(() => post({ ...command, move: { ...command.move, reference: '1' } })).toThrow();
    const receipt = post(command);
    expect(post(command)).toEqual(receipt);
  }
  const { plan } = read();
  expect(plan.rows[0]).toMatchObject({
    free: '2',
    staged: '0',
    issued: '2',
    returned: '1',
    wip: '1',
    remaining: '4',
    short: '2',
  });
  expect(
    plan.history
      .slice(0, 2)
      .map(({ movement: m }) => [m.action, m.reference, m.area, m.bin, m.lot, m.stock_change]),
  ).toEqual([
    ['return', '3', 'STORES', 'A-12', 'L-7', '1'],
    ['put_back', '2', 'STORES', 'A-12', 'L-7', '1'],
  ]);
  expect(plan.history.find((event) => event.revision === '3')?.open_quantity).toBe('1');
  expect(plan.history.find((event) => event.revision === '2')?.open_quantity).toBe('0');
});
