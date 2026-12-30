import { expect, it } from 'vitest';
import {
  readIndividualJob,
  readAssemblyPage,
  validIndividualIntent,
  individualReference,
  validIndividualReference,
} from './individualProtocol';
import {
  context,
  individualBasis,
  assemblyPage,
  bomJob,
  preparedIndividual,
  generatedIndividual,
} from './individualTestFixtures';
import { tableJob } from './reportTestFixtures';

it('reads only this person’s closed assembly page with a server planning date', () => {
  expect(readAssemblyPage(assemblyPage(), context.instance_id)).toEqual(assemblyPage());
  expect(() =>
    readAssemblyPage(
      { ...assemblyPage(), context: { ...context, instance_id: '9'.repeat(36) } },
      context.instance_id,
    ),
  ).toThrow();
  const value = assemblyPage();
  value.result.items[0].part_assy = 'P' as 'A';
  expect(() => readAssemblyPage(value, context.instance_id)).toThrow();
});

it('rejects malformed assembly shelf quantities before suggesting a work order', () => {
  const page = assemblyPage();
  const row = page.result.items[0];
  row.stock_targets = {
    minimum: 5,
    maximum: 12,
    shortage_to_minimum: 2,
    replenishment_quantity: 9,
  };
  expect(readAssemblyPage(page, context.instance_id).result.items[0].stock_targets).toEqual(
    row.stock_targets,
  );
  row.stock_targets.replenishment_quantity = -9;
  expect(() => readAssemblyPage(page, context.instance_id)).toThrow();
});

it('accepts owned unit BOM, retained manual review and generated packet originals', () => {
  for (const job of [bomJob(), preparedIndividual(), generatedIndividual()]) {
    expect(readIndividualJob(job, context)).toEqual(job);
  }
  expect(() => readIndividualJob(tableJob(), context)).toThrow();
  expect(() =>
    readIndividualJob(bomJob(), { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' }),
  ).toThrow();
});

it('retains the backend warning reasons and explicit drawing exclusions', () => {
  const job = preparedIndividual(),
    review = job.reviewed!;
  review.source.is_stale = true;
  review.warning_ids = [job.job_id + ':source', job.job_id + ':drawings'];
  review.missing_drawings = ['UTLN-TEST'];
  review.drawing_problems = [
    { part_number: 'UTLN-TEST', reason: 'root_unavailable', filename: '' },
  ];
  review.packets[0].drawings = [];
  expect(readIndividualJob(job, context)).toEqual(job);
  review.drawing_problems[0].filename = 'private\\drawing.pdf';
  expect(() => readIndividualJob(job, context)).toThrow();
});

it('rejects changed roots, private paths, order identities and nonmatching outcomes', () => {
  const changed = preparedIndividual();
  changed.reviewed!.packets[0].root.qty_required = 2;
  expect(() => readIndividualJob(changed, context)).toThrow();
  const privateRoot = preparedIndividual();
  Object.assign(privateRoot.reviewed!.packets[0].root, { override_print_file: 'private.pdf' });
  expect(() => readIndividualJob(privateRoot, context)).toThrow();
  expect(() => readIndividualJob({ ...preparedIndividual(), state: 'queued' }, context)).toThrow();
  const duplicated = generatedIndividual();
  duplicated.pdf!.packets.push({ ...duplicated.pdf!.packets[0] });
  expect(() => readIndividualJob(duplicated, context)).toThrow();
  expect(() =>
    readIndividualJob(
      { ...bomJob(), state: 'failed', bom: null, error: 'generation_failed' },
      context,
    ),
  ).toThrow();
});

it('binds retained intents to closed manual input and this preparation’s warning identities', () => {
  const prepare = {
    kind: 'prepare',
    ...individualBasis,
    library: null,
    items: [{ part_number: 'UTLN-TEST', qty: 3 }],
  };
  expect(validIndividualIntent(prepare)).toBe(true);
  expect(validIndividualIntent({ ...prepare, output_path: 'elsewhere' })).toBe(false);
  expect(validIndividualIntent({ ...prepare, items: [...prepare.items, ...prepare.items] })).toBe(
    false,
  );
  expect(
    validIndividualIntent({ ...prepare, items: [{ part_number: 'UTLN-TEST', qty: true }] }),
  ).toBe(false);
  expect(validIndividualIntent({ kind: 'bom', ...individualBasis, part_number: 'UTLN-TEST' })).toBe(
    true,
  );
  const generate = {
    kind: 'generate',
    expected_context: context,
    preparation_id: '2'.repeat(32),
    accepted_warning_ids: ['2'.repeat(32) + ':source'],
  };
  expect(validIndividualIntent(generate)).toBe(true);
  expect(
    validIndividualIntent({ ...generate, accepted_warning_ids: ['3'.repeat(32) + ':source'] }),
  ).toBe(false);
  expect(validIndividualIntent({ ...generate, items: prepare.items })).toBe(false);
});

it('accepts service code-point bounds in catalog, BOM and retained recovery identities', () => {
  for (const count of [129, 256]) {
    const part = '\u{10400}'.repeat(count);
    const page = assemblyPage();
    page.result.items[0].partno = part;
    expect(readAssemblyPage(page, context.instance_id).result.items[0].partno).toBe(part);
    const job = bomJob();
    job.bom!.root.part_number = part;
    const intent = { kind: 'bom' as const, ...individualBasis, part_number: part };
    expect(validIndividualIntent(intent)).toBe(true);
    expect(readIndividualJob(job, context).bom!.root.part_number).toBe(part);
    expect(
      validIndividualReference(JSON.parse(JSON.stringify(individualReference(job, intent)))),
    ).toBe(true);
  }
  const page = assemblyPage();
  page.result.items[0].partno = '\u{10400}'.repeat(257);
  expect(() => readAssemblyPage(page, context.instance_id)).toThrow();
});
