/** Synthetic service evidence for packet inspection tests only. */
import type { IndividualWorkResponse, PacketInspection } from './generated/types.gen';

export function packetFixture(
  job: IndividualWorkResponse,
  number: number,
  now: number,
): PacketInspection {
  const pdf = job.pdf!;
  const row = pdf.packets[number - 1];
  const observed_at = new Date(now - 20000).toISOString();
  const confirmed_at = new Date(now - 60000).toISOString();
  const token = job.job_id.toUpperCase().match(/.{8}/g)!.join('-');
  return {
    reference: 'WO-' + token + '-' + String(number).padStart(3, '0'),
    packet: {
      document_job_id: job.job_id,
      packet_number: number,
      preparation_id: pdf.preparation_id,
      instance_id: job.context.instance_id,
      artifact_sha256: row.artifact.sha256,
      part_number: row.part_number,
      revision: 'R1',
      quantity: row.qty,
    },
    components: [
      {
        component_number: 1,
        item_number: '10',
        part_number: 'CLIP',
        uom: 'EA',
        description: 'Retaining clip',
        packet_required: String(row.qty * 2),
      },
    ],
    state: 'verified',
    observed_at,
    valid_until: new Date(now + 120000).toISOString(),
    release: {
      job_id: 'JOB-87',
      release_id: 'REL-3',
      routing_revision: 'ROUTE-42',
      target: '8',
      part_number: row.part_number,
      revision: 'R1',
      state: 'in_progress',
      operations: [
        { operation_id: '10', name: 'Cut', work_center: 'SAW', state: 'complete' },
        { operation_id: '20', name: 'Weld', work_center: 'CELL-2', state: 'in_progress' },
      ],
    },
    progress: {
      observed_at,
      operation_id: '20',
      confirmed_at,
      good: '5',
      scrap: '1',
      in_process: '2',
      remaining_good: '3',
      over_target: '0',
      replacement_decision: 'pending',
      replacement_quantity: '1',
    },
    materials: {
      observed_at,
      lines: [
        {
          component_number: 1,
          uom: 'EA',
          required: '10',
          issued: '6',
          returned: '1',
          scrapped: '0',
          outstanding: '5',
          excess: '0',
          movements: [
            {
              movement_id: 'ISSUE-5',
              kind: 'issue',
              original_issue_id: null,
              quantity: '6',
              posted_at: confirmed_at,
            },
            {
              movement_id: 'RETURN-6',
              kind: 'return',
              original_issue_id: 'ISSUE-5',
              quantity: '1',
              posted_at: confirmed_at,
            },
          ],
        },
      ],
    },
  };
}
