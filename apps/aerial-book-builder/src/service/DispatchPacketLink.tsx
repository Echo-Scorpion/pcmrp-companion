import { lazy, Suspense, useContext, useState } from 'react';
import { sameContext } from '../lib/remoteProtocol';
import { UserAccessContext } from './userAccess';
import { LookupDialog } from './LookupDialog';
import type { IndividualWorkResponse } from './generated/types.gen';
import type { InventorySession } from './inventorySession';
import type { PacketSeed } from './DispatchReleasePanel';

const EmployeeWork = lazy(() => import('./EmployeeWork'));

/** A supervisor can inspect a packet's release. Only an explicit release inside My Work creates a job. */
export function DispatchPacketLink({
  job,
  session,
}: {
  job: IndividualWorkResponse;
  session: InventorySession;
}) {
  const access = useContext(UserAccessContext);
  const [seed, setSeed] = useState<PacketSeed | null>(null);
  if (
    !job.pdf ||
    job.state !== 'completed' ||
    !access?.systems?.enabled.includes('dispatch') ||
    !access.systems.supervised.includes('dispatch') ||
    !sameContext(job.context, access.context) ||
    session.getActorSid() !== access.context.actor_sid ||
    !session.getSource()
  )
    return null;
  return (
    <details className="mt-3" aria-label="Link Work Order packets to My Work">
      <summary className="cursor-pointer text-sm font-semibold text-sky">Check in My Work</summary>
      <p className="my-2 text-sm text-steel">
        Work Order PDF ID <code className="select-all">{job.job_id}</code>. Open an existing job or
        review a separate build. Printing never releases work.
      </p>
      <div className="flex flex-wrap gap-2">
        {job.pdf.packets.map((packet) => (
          <button
            key={packet.artifact.artifact_id}
            type="button"
            className="workspace-button"
            onClick={() =>
              setSeed({
                job_id: job.job_id,
                part_number: packet.part_number,
                qty: packet.qty,
                business_date: job.business_date,
              })
            }
          >
            Check {packet.part_number} · {packet.qty}
          </button>
        ))}
      </div>
      {seed?.job_id === job.job_id && (
        <LookupDialog
          title={'Work Order packet · ' + seed.part_number}
          closeLabel="Close My Work"
          onClose={() => setSeed(null)}
        >
          <Suspense fallback={<p role="status">Loading My Work…</p>}>
            <EmployeeWork active session={session} initialPacket={seed} />
          </Suspense>
        </LookupDialog>
      )}
    </details>
  );
}
