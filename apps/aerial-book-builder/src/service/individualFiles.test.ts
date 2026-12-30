import { expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { individualFileAction, individualSelection } from './individualFiles';
import { generatedIndividual } from './individualTestFixtures';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
it('selects only the completed merged original or one of its ordered packet originals', () => {
  const job = generatedIndividual();
  expect(individualSelection(job).artifact).toEqual(job.pdf!.artifact);
  expect(individualSelection(job, job.pdf!.packets[0].artifact.artifact_id).artifact).toEqual(
    job.pdf!.packets[0].artifact,
  );
  expect(() => individualSelection(job, '9'.repeat(32))).toThrow();
  expect(() => individualSelection({ ...job, state: 'running', pdf: null })).toThrow();
});
it('uses central native work-order actions with closed original identities and save cancellation', async () => {
  const selected = individualSelection(generatedIndividual());
  vi.mocked(sidecarCall)
    .mockResolvedValueOnce({ available: true })
    .mockResolvedValueOnce({ saved: false });
  expect(await individualFileAction('download', selected)).toBe(true);
  expect(await individualFileAction('save', selected)).toBe(false);
  expect(sidecarCall).toHaveBeenNthCalledWith(1, 'service.work-orders.download', selected);
  expect(sidecarCall).toHaveBeenNthCalledWith(2, 'service.work-orders.save', selected);
  vi.mocked(sidecarCall).mockResolvedValueOnce({ available: false });
  await expect(individualFileAction('download', selected)).rejects.toThrow();
});
