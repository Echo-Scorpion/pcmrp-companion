import { expect, it } from 'vitest';
import { readSource } from './source';
import { newProcedure, newStep } from '../procedureWork';
import { mapDraft, splitStep, joinNext, rowProblem, splitLongInstructions } from './mapping';

const textSource = (text: string) =>
  readSource(new File([text], 'Work.txt'), async () => [], new AbortController().signal);

it('divides selected long instructions at word boundaries without splitting values or dropping notes', async () => {
  const line = 'Check 12.04±0.003. '.repeat(150).trim();
  const source = await textSource(line + '\n' + line);
  Object.assign(source.rows[0], { warning: 'See diagram.', expected: 'Line intact.' });
  source.rows[1].selected = false;
  const divided = splitLongInstructions(source);
  expect(divided.rows.length).toBe(4);
  const added = divided.rows.slice(0, 3);
  expect(added.map((r) => r.instruction).join('')).toBe(line);
  expect(added.map((r) => r.warning)).toEqual(['See diagram.', '', '']);
  expect(added.map((r) => r.expected)).toEqual(['Line intact.', '', '']);
  expect(
    added.every((r) => r.instruction.length <= 1200 && r.instruction.trim().endsWith('.')),
  ).toBe(true);
  expect(divided.rows.at(-1)).toEqual(source.rows[1]);
  expect(() =>
    splitLongInstructions({
      ...source,
      rows: [{ ...source.rows[0], instruction: '3'.repeat(1300) }],
    }),
  ).toThrow(/cursor/i);
});

it('splits long steps at the cursor and joins paragraphs without dropping edits or changing the source', async () => {
  const text = 'A'.repeat(1198) + ' 🛠 gauge ±0.2';
  const source = await textSource(text + '\nSecond line');
  source.rows[0].expected = 'The indicator matches.';
  expect(() => splitStep(source, 0, 1200)).toThrow(/cursor/i);
  const split = splitStep(source, 0, 1198);
  expect(split.rows[0].instruction + split.rows[1].instruction).toEqual(text);
  expect(split.rows[1].parts[0].text).toBe(text);
  expect(split.rows[0].expected).toBe('The indicator matches.');
  expect(split.rows[1].expected).toBe('');
  expect(split.rows.map((row) => rowProblem(row))).toEqual([null, null, null]);
  split.rows[2].warning = 'Mind the edge.';
  expect(() => joinNext(split, 1)).toThrow(/warning/i);
  split.rows[2].warning = '';
  const joined = joinNext(split, 1);
  expect(joined.rows[1].instruction).toBe(' 🛠 gauge ±0.2\nSecond line');
  expect(joined.rows[1].parts.map((p) => p.number)).toEqual([1, 2]);
  expect(source.rows).toHaveLength(2);
  expect(rowProblem({ ...source.rows[1], title: 'A'.repeat(97) })).toMatch(/title/);
  expect(rowProblem({ ...source.rows[1], instruction: '25\u200B0' })).toMatch(/hidden/);
});

it('never discards source or translated work, metadata, or the end of an overlong import', async () => {
  const translated = { ...newStep(), warning: 'Precaución' };
  const existing = {
    ...newProcedure({ partNumber: 'XYZ' }),
    translations: [{ title: 'Equipo', language: 'es', steps: [translated] }],
  };
  const source = await textSource('A\nB');
  expect(() => mapDraft(existing, source, 'fill')).toThrow(/empty/);
  expect(() =>
    mapDraft(
      { ...existing, translations: [], steps: [{ ...newStep(), check: { kind: 'pass' } }] },
      source,
      'fill',
    ),
  ).toThrow(/empty/);
  expect(() =>
    mapDraft(
      { ...existing, translations: [], steps: [Object.assign(newStep(), { planned_seconds: 20 })] },
      source,
      'fill',
    ),
  ).toThrow(/empty/);
  const { content, at } = mapDraft(existing, source, 'append');
  expect(at).toBe(1);
  expect(content.part_number).toBe('XYZ');
  expect(content.translations?.[0].steps).toEqual([translated, newStep(), newStep()]);
  expect(() => mapDraft({ ...existing, steps: [] }, source, 'append')).toThrow(/translation/i);
  const long = { ...newProcedure({}), steps: Array.from({ length: 39 }, newStep) };
  expect(() => mapDraft(long, source, 'append')).toThrow(/40/);
  expect(mapDraft(long, source, 'fill').content.steps).toHaveLength(40);
  source.rows[0].selected = false;
  source.rows[1].instruction = 'm'.repeat(1201);
  expect(() => mapDraft(existing, source, 'append')).toThrow(/1,200/);
  source.rows[1].selected = false;
  expect(() => mapDraft(existing, source, 'append')).toThrow(/select/i);
});

it('replaces a shared blank only, maps selected edits, and leaves omitted steps available separately', async () => {
  const input = {
    ...newProcedure({}),
    translations: [{ title: 'Equipo', language: 'es', steps: [newStep()] }],
  };
  const source = await textSource('Intro\nA\nB\nC');
  source.rows[0].selected = false;
  Object.assign(source.rows[1], {
    title: 'A1',
    instruction: 'Measure.',
    expected: 'Line visible.',
    warning: 'Check the revision.',
  });
  source.rows[2].selected = false;
  const { content, at, remaining } = mapDraft(input, source, 'fill');
  expect(at).toBe(0);
  expect(content.steps).toEqual([
    {
      title: 'A1',
      instruction: 'Measure.',
      expected: 'Line visible.',
      warning: 'Check the revision.',
    },
    { ...newStep(), title: 'C', instruction: 'C' },
  ]);
  expect(content.translations).toEqual([
    { title: 'Equipo', language: 'es', steps: [newStep(), newStep()] },
  ]);
  expect(remaining.map((r) => r.instruction)).toEqual(['Intro', 'B']);
  expect(JSON.stringify(content)).not.toContain('Work.txt');
  expect(input.translations[0].steps).toEqual([newStep()]);
  expect(input.steps).toEqual([newStep()]);
});

it('rejects a bad source as a whole with actionable guidance and drops late Word results', async () => {
  const parse = (file: File, lines: string[] = ['A']) =>
    readSource(file, async () => lines, new AbortController().signal);
  await expect(parse(new File(['x'], 'book.docm'))).rejects.toThrow(/PDF.*DOCX.*TXT/);
  await expect(parse(new File([], 'blank.txt'))).rejects.toThrow(/empty/);
  await expect(parse(new File([new Uint8Array([255])], 'wrong.txt'))).rejects.toThrow(/UTF-8/);
  await expect(parse(new File(['\u0000Binary code'], 'binary.txt'))).rejects.toThrow(/UTF-8/);
  await expect(parse(new File(['x'], 'scan.docx'), ['\n'])).rejects.toThrow(/PDF/);
  await expect(parse(new File(['x'], 'manual.docx'), Array(2000).fill('A'))).rejects.toThrow(
    /split/i,
  );
  await expect(parse(new File(['x'], 'manual.docx'), ['x'.repeat(500_000)])).rejects.toThrow(
    /split/i,
  );
  const controller = new AbortController();
  const read = readSource(new File(['x'], 'book.docx'), async () => ['late'], controller.signal);
  controller.abort();
  await expect(read).rejects.toMatchObject({ name: 'AbortError' });
});

it('reads a UTF-8 list losslessly, including long original content and engineering symbols', async () => {
  const long = '✓ '.repeat(790) + '±0.025 mm';
  const source = await readSource(
    new File(['\uFEFFPaso 1\r\n\r\n' + long], 'sheet.txt'),
    async () => {
      throw Error('Unexpected Word read');
    },
    new AbortController().signal,
  );
  expect(source.kind).toBe('txt');
  expect(source.rows.map((r) => r.instruction)).toEqual(['Paso 1', long]);
  expect(source.rows[1].parts).toEqual([{ number: 3, text: long }]);
  expect(source.rows[1].title).toBe('Line 3');
});

it('keeps Word paragraphs and table cells in order without inventing results or warnings', async () => {
  const controller = new AbortController();
  const file = new File(['synthetic'], 'book.DOCX');
  const source = await readSource(
    file,
    async (input, signal) => {
      expect(input).toBe(file);
      expect(signal).toBe(controller.signal);
      return ['Find the fixture.', '', 'Row A\tBlue line\t0.045 in'];
    },
    controller.signal,
  );
  expect(source.rows.map((r) => r.instruction)).toEqual([
    'Find the fixture.',
    'Row A\tBlue line\t0.045 in',
  ]);
  expect(source.rows[1]).toMatchObject({ expected: '', warning: '', selected: true });
});
