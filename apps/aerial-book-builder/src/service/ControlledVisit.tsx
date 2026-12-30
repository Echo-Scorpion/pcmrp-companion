import { Fragment, useContext, useState, useLayoutEffect, type ReactNode } from 'react';
import { ControlledActivation } from './useControlledTask';
import { WorkspaceVisitContext } from './workspaceVisit';
import { cleanScope, scopeText } from './controlledModel';
import type { ControlledPageProps, ControlledSystem } from './controlledClient';
import type { CompanyLink } from './companyLinks';

type Destination = Pick<ControlledPageProps, 'target' | 'initialSelection'>;
type Request = Destination & { key: string | CompanyLink };
type Visit = {
  current?: Request;
  seen?: Request['key'];
  pending?: Request;
  sequence: number;
  dirty: boolean;
};

export type ControlledDesk = Destination & {
  dirty: boolean;
  setDirty: (changed: boolean) => void;
  changeWork: () => void;
  pending?: { label: string; stay: () => void; open: () => void };
};

type Props = Destination & {
  system: ControlledSystem;
  active: boolean;
  children: (desk: ControlledDesk) => ReactNode;
};

function destination(
  { target, initialSelection, system }: Props,
  link?: CompanyLink,
): Request | undefined {
  if (!target && !initialSelection) return;
  const scope = cleanScope(target ?? {});
  const { code, revision, link_id, version } = initialSelection ?? {};
  // Back keeps the original link. A fresh My Work click can request the
  // same issue again after the operator has moved to a different response.
  const key =
    link?.target.page === system ? link : JSON.stringify([scope, code, revision, link_id, version]);
  return { key, target: scope, initialSelection };
}

function describe({ target, initialSelection }: Destination) {
  const { code, revision, link_id, version } = initialSelection ?? {};
  return (
    [
      code,
      revision && 'revision ' + revision,
      link_id && 'work record ' + link_id,
      version && 'response ' + version,
      scopeText(target ?? {}),
    ]
      .filter(Boolean)
      .join(' · ') || 'the requested work'
  );
}

// One in-memory desk per authorized system. Ordinary menu visits resume the
// current selection, even when the host drops its link props while away.
export function ControlledVisit(props: Props) {
  const company = useContext(WorkspaceVisitContext)?.company;
  const request = props.active ? destination(props, company) : undefined;
  const [visit, setVisit] = useState<Visit>(() => ({
    current: request,
    seen: request?.key,
    sequence: 0,
    dirty: false,
  }));
  const { current, pending, sequence, dirty } = visit;
  const { markDirty } = useContext(ControlledActivation);
  // React suspends this editor's effects while hidden. The authorized parent
  // owns its marker until the edit is discarded, saved or access is lost.
  useLayoutEffect(() => {
    markDirty?.(dirty);
  }, [markDirty, dirty]);
  function open(next?: Request) {
    setVisit({ current: next, seen: request?.key, sequence: sequence + 1, dirty: false });
  }
  if (props.active && request?.key !== visit.seen) {
    if (!request || request.key === current?.key)
      setVisit({ ...visit, seen: request?.key, pending: undefined });
    else if (dirty) setVisit({ ...visit, seen: request.key, pending: request });
    else open(request);
  }
  return (
    <Fragment key={sequence}>
      {props.children({
        target: current?.target,
        initialSelection: current?.initialSelection,
        dirty,
        setDirty: (changed) => {
          if (dirty !== changed) setVisit((value) => ({ ...value, dirty: changed }));
        },
        changeWork: () => open(),
        pending: pending && {
          label: describe(pending),
          stay: () => setVisit({ ...visit, pending: undefined }),
          open: () => open(pending),
        },
      })}
    </Fragment>
  );
}
