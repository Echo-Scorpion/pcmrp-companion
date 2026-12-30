import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ControlledAnswers } from './ControlledAnswers';
import { ControlledFieldDesigner } from './ControlledFieldDesigner';
import { assignmentScope } from './companyLinks';
import {
  designProblem,
  normalizeField,
  packAnswers,
  scopeProblem,
  type Responses,
} from './controlledModel';
import { responseProgress } from './controlledLibrary';
import type { ControlledField } from './generated/types.gen';

const width: ControlledField = {
  key: 'width',
  kind: 'measurement',
  label: 'Width',
  unit: 'mm',
  required: true,
  minimum: '2.500',
  maximum: '3.000',
  hint: 'Measure at the center.',
};
const surface: ControlledField = {
  key: 'surface',
  kind: 'pass_fail',
  label: 'Surface',
  required: true,
};
const proof: ControlledField = {
  key: 'proof',
  kind: 'signoff',
  label: 'Gauge checked',
  required: true,
};
const note: ControlledField = {
  key: 'text',
  kind: 'text',
  label: 'Operator comments',
  required: false,
};
const checks = [width, surface, proof, note];

it('matches exact scaled measurements to inclusive bounds across sign and precision changes', () => {
  const ticks = [
    -99_999_999_999_999_999_999_999n,
    -100_000_000n,
    -1n,
    0n,
    1n,
    100_000_000n,
    99_999_999_999_999_999_999_998n,
    99_999_999_999_999_999_999_999n,
  ];
  function printed(value: bigint) {
    const digits = (value < 0n ? -value : value).toString().padStart(9, '0');
    return (value < 0n ? '-' : '') + digits.slice(0, -8) + '.' + digits.slice(-8);
  }
  for (const min of ticks)
    for (const max of ticks) {
      const field = { ...width, minimum: printed(min), maximum: printed(max) };
      expect(Boolean(designProblem([field]))).toBe(min > max);
      if (min > max) continue;
      for (const tick of ticks) {
        const reading = printed(tick);
        const values = { width: ' ' + reading + ' ' };
        const progress = responseProgress([field], values);
        expect(progress.invalid).toEqual([]);
        expect(progress.exceptions).toEqual(tick < min || tick > max ? [field] : []);
        expect(packAnswers([field], values, false)).toEqual([{ key: width.key, value: reading }]);
      }
    }
});

it('preserves template order with partial drafts and never copies an inherited answer or a draft signoff', () => {
  const fields = [...checks, { ...note, key: 'constructor', required: true }];
  for (let mask = 0; mask < 32; mask++) {
    const input = ['2.7000', 'Pass', true, '  abc  ', '0'];
    const values: Responses = Object.fromEntries(
      [...fields].reverse().flatMap((field) => {
        const i = fields.indexOf(field);
        return mask & (1 << i) ? [[field.key, input[i]]] : [];
      }),
    );
    values.obsolete = 'prior revision';
    const missing = fields.filter((field, i) => field.required && !(mask & (1 << i)));
    expect(responseProgress(fields, values).missing).toEqual(missing);
    const all = packAnswers(fields, values, false);
    const draft = packAnswers(fields, values, true);
    expect(all.map((item) => item.key)).toEqual(
      fields.filter((_, i) => mask & (1 << i)).map((field) => field.key),
    );
    expect(draft).toEqual(all.filter((answer) => answer.key !== proof.key));
    if (mask & 8) expect(draft).toContainEqual({ key: note.key, value: 'abc' });
    if (mask & 16) expect(draft).toContainEqual({ key: 'constructor', value: '0' });
  }
});

it('classifies calendar dates and whole numbers without carrying values across field kinds', () => {
  const integer: ControlledField = { ...width, kind: 'integer', minimum: '-1', maximum: '1' };
  const day: ControlledField = { ...note, kind: 'date', required: true };
  for (const year of [1, 4, 100, 400, 1600, 1900, 2000, 2023, 2024, 2100, 9999]) {
    const leap = year % 400 === 0 || (year % 4 === 0 && year % 100 !== 0);
    for (const end of [28, 29, 30]) {
      const value = String(year).padStart(4, '0') + '-02-' + end;
      expect(responseProgress([day], { text: value }).invalid.length).toBe(
        end > (leap ? 29 : 28) ? 1 : 0,
      );
    }
  }
  for (const input of ['-2', '-1', '-0', '0', '01', '2', '999999999999999']) {
    const result = responseProgress([integer], { width: input });
    expect(result.invalid).toEqual([]);
    expect(result.exceptions.length).toBe(Math.abs(Number(input)) > 1 ? 1 : 0);
  }
  for (const bad of ['0.0', '1,0', '-', '1e2', '3 mm', '1'.repeat(16)]) {
    expect(responseProgress([integer], { width: bad }).invalid).toEqual([integer]);
  }
  for (const kind of ['text', 'signoff', 'date', 'choice', 'pass_fail'] as const) {
    const normalized = normalizeField({ ...integer, kind, choices: [' Left ', ' Right '] });
    expect(normalized.unit).toBeUndefined();
    expect(normalized.minimum).toBeUndefined();
    expect(normalized.maximum).toBeUndefined();
    expect(normalized.choices).toEqual(kind === 'choice' ? ['Left', 'Right'] : undefined);
  }
});

it('keeps released form references and each repeated operation distinct on both sides of the length cutoff', () => {
  const job = 'WO-0000000000000001';
  for (const size of [1, 255, 256, 257]) {
    const value = '0'.repeat(size);
    const source = {
      part_number: value,
      revision: value,
      demand: { serial: value, sales_order: value },
    };
    for (const operation of [1, 10, 100]) {
      const prefix = operation + ' · ';
      for (const length of [119, 120, 121, 256]) {
        const name = 'N'.repeat(length - prefix.length);
        const scope = assignmentScope(job, source, operation, ' ' + name + ' ');
        expect(scope).toEqual({
          part: value,
          serial: value,
          order_number: value,
          bom_revision: value,
          job,
          operation: length <= 120 ? prefix + name : 'Operation ' + operation,
        });
        expect(scope.operation).not.toBe(
          assignmentScope(job, source, operation + 1, name).operation,
        );
        expect(Boolean(scopeProblem(scope, true, true))).toBe(size > 256);
      }
    }
  }
});

it('flags disallowed field descriptions and free text before a supervisor approves or a worker signs', () => {
  for (const bad of ['Gauge\tID', 'See https://example.invalid', 'file:example']) {
    for (const patch of [
      { label: bad },
      { hint: bad },
      { unit: bad },
      { kind: 'choice' as const, choices: ['Left', bad] },
    ]) {
      expect(designProblem([{ ...width, ...patch }])).toBeTruthy();
    }
    expect(responseProgress([note], { text: bad }).invalid).toEqual([note]);
  }
  for (const text of ['Held\nMeasure again', '0', 'A'.repeat(1000)]) {
    expect(responseProgress([note], { text }).invalid).toEqual([]);
  }
  expect(responseProgress([note], { text: 'A'.repeat(1001) }).invalid).toEqual([note]);
});

it('counts usable required answers and associates hints, exceptions and errors with their own controls', () => {
  for (const [reading, valid, exception] of [
    ['', false, false],
    ['2,8', false, false],
    ['2.499', true, true],
    ['3', true, false],
  ] as const) {
    const view = render(
      h(ControlledAnswers, {
        fields: checks,
        values: { width: reading, proof: true, surface: 'Pass' },
        change: vi.fn(),
      }),
    );
    expect(view).toContain((valid ? 3 : 2) + ' of 3 required answers valid');
    const input = view.match(/<input[^>]*name="width"[^>]*>/)?.[0] ?? '';
    expect(input.includes('aria-invalid="true"')).toBe(Boolean(reading) && !valid);
    const description = input.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(description).toBeTruthy();
    const hint = view.split('id="' + description + '"')[1]?.split('</div>')[0] ?? '';
    expect(hint).toContain('Measure at the center.');
    expect(hint).toContain('mm');
    expect(hint).toContain('2.500 to 3.000');
    expect(hint.includes('Exception')).toBe(exception);
    expect(view.includes('First missing answer')).toBe(!reading);
    expect(view.includes('Fix answer')).toBe(Boolean(reading) && !valid);
  }
});

it('keeps explicit reorder controls and explains template capacity and choice limits to first time authors', () => {
  for (const size of [1, 2, 59, 60]) {
    const fields: ControlledField[] = Array.from({ length: size }, (_, index) => ({
      key: 'f' + index,
      label: 'Side ' + index,
      kind: 'choice',
      required: index % 2 === 0,
      choices: ['Left', 'Right'],
    }));
    const view = render(h(ControlledFieldDesigner, { fields, change: vi.fn() }));
    expect(view).toContain(size + ' of 60 fields');
    expect(view).toContain('2 to 20 distinct choices');
    expect(view).toContain(Math.ceil(size / 2) + ' required');
    expect(view).toContain('Move field 1 up');
    expect(view).toContain('Move field ' + size + ' down');
    expect(view).toContain('Duplicate field ' + size);
    expect(view).toContain('Insert after field ' + size);
    expect(view).toContain('Remove field ' + size);
    expect(view.includes('Field limit reached')).toBe(size === 60);
  }
});
