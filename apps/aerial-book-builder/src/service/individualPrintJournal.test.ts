import { expect, it } from 'vitest';
import { MemoryStorage } from '../pilot/testFixtures';
import { individualSelection } from './individualFiles';
import { generatedIndividual } from './individualTestFixtures';
import { printRequest } from './reportPrintTestFixtures';
import {
  GroupReferenceJournal,
  groupIntentJournal,
  savedPrintRoots,
} from './individualPrintJournal';

function fixture() {
  const selection = individualSelection(generatedIndividual());
  const { submission_id: group_id, ...rest } = printRequest(selection);
  const request = { ...rest, group_id, replaces_revision: null };
  const storage = new MemoryStorage(),
    instance = selection.context.instance_id;
  return {
    selection,
    request,
    storage,
    instance,
    references: new GroupReferenceJournal(instance, storage),
    commands: groupIntentJournal(instance, storage),
  };
}
it('keeps pending and acknowledged print roots reachable independently of generation Forget', () => {
  const { selection, request, storage, instance, references, commands } = fixture();
  const pending = commands.retain({ kind: 'submit', expected_context: selection.context, request });
  storage.setItem(
    `pcmrp-service:v1:${instance}:individual-forgotten:${selection.job_id}`,
    JSON.stringify({ version: 1, context: selection.context, job_id: selection.job_id }),
  );
  expect(savedPrintRoots(instance, selection.context, storage)).toEqual([selection]);
  references.retain(request); // This route must exist before acknowledging.
  commands.acknowledge(pending.id);
  expect(savedPrintRoots(instance, selection.context, storage)).toEqual([selection]);
  expect(
    savedPrintRoots(instance, { ...selection.context, actor_sid: 'S-1-5-21-1-2-3-1002' }, storage),
  ).toEqual([]);
  expect(
    storage.getItem(`pcmrp-service:v1:${instance}:individual-job:${selection.job_id}`),
  ).toBeNull();
});
it('retains immutable bounded references and leaves existing entries unchanged', () => {
  const { request, references } = fixture();
  references.retain(request);
  references.retain(request);
  expect(() => references.retain({ ...request, copies: 2 })).toThrow();
  for (let index = 1; index < 64; index++)
    references.retain({ ...request, group_id: crypto.randomUUID() });
  expect(references.load()).toHaveLength(64);
  expect(() => references.retain({ ...request, group_id: crypto.randomUUID() })).toThrow();
  expect(references.load()[0]).toEqual(request);
});
