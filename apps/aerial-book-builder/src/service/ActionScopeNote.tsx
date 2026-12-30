import { useContext } from 'react';
import {
  ActionMode,
  engineeringScope,
  policyScope,
  purchaseScope,
  type ActionNote,
  type EngineeringStep,
  type ReceiptStep,
} from './actionScope';
import type { ServiceContext } from './generated/types.gen';
import type { OrderPanelProps } from './purchaseBoard';
import { UserAccessContext } from './userAccess';
import './actionScope.css';

function Scope({ note }: { note: ActionNote | null }) {
  if (!note) return null;
  return (
    <div className="operator-scope">
      <strong>{note.title}</strong> {note.effect}
      {note.destination && (
        <div>
          Release destination · <strong>{note.destination}</strong>
        </div>
      )}
    </div>
  );
}
export function EngineeringScope(step: EngineeringStep) {
  return (
    <Scope note={engineeringScope(useContext(ActionMode), useContext(UserAccessContext), step)} />
  );
}
export function PurchaseScope({ view, receipt }: { view: OrderPanelProps; receipt?: ReceiptStep }) {
  return <Scope note={purchaseScope(view, useContext(UserAccessContext), receipt)} />;
}
export function PolicyScope({
  context,
  kind,
}: {
  context: ServiceContext;
  kind: 'classification' | 'part-lead' | 'type-default';
}) {
  return (
    <Scope
      note={policyScope(useContext(ActionMode), useContext(UserAccessContext), context, kind)}
    />
  );
}
