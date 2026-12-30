import { useUiText } from '../interfaceLanguage';
import type { ProcedureResponse, ProcedureSummary } from '../generated/types.gen';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData } from '../leanHooks';
import { LeanLoading, LeanProblem } from '../LeanShared';
import { comparisonAvailable } from './available';
import { ComparisonView } from './ComparisonView';

export default function Compare({
  owner,
  detail,
  other,
  review = false,
  language,
}: {
  owner: LeanOwner;
  detail: ProcedureResponse;
  other: ProcedureSummary;
  review?: boolean;
  language?: string;
}) {
  const t = useUiText();
  const enabled = comparisonAvailable(owner, detail, other);
  const view = useLeanData(
    owner,
    lean.procedure,
    {
      procedure_id: other.procedure_id,
      revision: other.revision,
    },
    enabled,
  );
  if (
    !enabled ||
    (view.data &&
      (!comparisonAvailable(owner, detail, other, view.data) ||
        (review && view.data.current?.revision !== other.revision)))
  )
    return (
      <LeanProblem
        message={t(
          'These revisions could not be verified. Refresh the procedure and choose the comparison again.',
        )}
      />
    );
  if (!view.data) return <LeanLoading {...view} />;
  const [earlier, later] =
    BigInt(other.revision) < BigInt(detail.selected.revision)
      ? [view.data, detail]
      : [detail, view.data];
  return (
    <ComparisonView
      owner={owner}
      earlier={earlier}
      later={later}
      only={review}
      initialLanguage={language ?? detail.content.language}
    />
  );
}
