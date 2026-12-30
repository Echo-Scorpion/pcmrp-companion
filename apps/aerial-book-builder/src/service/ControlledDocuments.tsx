import { useContext, useState } from 'react';
import { Cloud, Files } from 'lucide-react';
import { LinkedLibrary } from './LinkedLibraryView';
import { WorkspaceVisitContext } from './workspaceVisit';
import { ControlledWorkspace } from './ControlledWorkspace';
import type { ControlledPageProps } from './controlledClient';
import './linkedLibrary.css';

export default function ControlledDocuments(props: ControlledPageProps) {
  const company = useContext(WorkspaceVisitContext)?.company;
  const visit =
    company?.target.page === 'documents'
      ? company
      : JSON.stringify([props.target, props.initialSelection]);
  const [linkedAt, select] = useState<typeof visit | null>(null);
  // A fresh job or BOM link always opens its pinned controlled revision.
  const linked = linkedAt !== null && linkedAt === visit;
  if (props.active && linkedAt !== null && linkedAt !== visit) select(null);
  return (
    <section className="lk-desk" aria-label="Documents">
      {props.active && (
        <div role="group" aria-label="Document source" className="lk-switch">
          <button type="button" aria-pressed={!linked} onClick={() => select(null)}>
            <Files size={16} />
            Controlled documents
          </button>
          <button type="button" aria-pressed={linked} onClick={() => select(visit)}>
            <Cloud size={17} />
            SharePoint
          </button>
        </div>
      )}
      <ControlledWorkspace
        {...props}
        system="documents"
        library={
          linked && props.active
            ? {
                close: () => select(null),
                render: (offer) => (
                  <LinkedLibrary
                    context={props.session.getSource()!.context}
                    refreshAccess={props.session.refreshAccess}
                    offer={offer}
                  />
                ),
              }
            : undefined
        }
      />
    </section>
  );
}
