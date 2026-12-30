import type { BomRoutingOperation } from './generated/types.gen';

type Operation = { operation: string; routing?: BomRoutingOperation | null };

export function operationKey({ operation, routing }: Operation) {
  // Job IDs have an uppercase WO- prefix. Typed names can never share their key.
  return routing
    ? [routing.job_id, routing.routing_fingerprint, routing.operation_id].join('/')
    : operation.trim().toLowerCase();
}

export function routingLabel(step: BomRoutingOperation) {
  return `${step.name} · #${step.operation_id} · ${step.work_center} · ${step.job_id} · Route ${step.routing_revision} · ${step.build_on}`;
}

export function operationLabel({ operation, routing }: Operation) {
  return routing ? routingLabel(routing) : operation;
}
