import { UiFailure } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import type { SkillsMatrixEdition } from '../generated/types.gen';
import { LeanPrint } from '../LeanShared';
import { SkillsQr } from '../SkillsQr';
import type { LeanOwner } from '../leanClient';
import { training } from '../skillsClient';
import { matrixWorkbook } from './matrixReport';
import ExcelExport from '../ExcelExport';
import { LiveBoard } from './LiveBoard';

export function MatrixLabel({ edition }: { edition: SkillsMatrixEdition }) {
  const { matrix_id, definition, latest_version, version, qr } = edition;
  if (!qr?.length || definition.archived || latest_version !== version) return null;
  return (
    <div className="skills-slips">
      <section data-fit className="skills-slip sm-slip">
        <div>
          <strong>Companion · Skills</strong>
          <h3>{definition.name}</h3>
          <p>
            Sign in as a Skills supervisor. In Named matrices, scan or type the code and choose Open
            matrix.
          </p>
          <p>Opens the latest saved matrix. Check the refresh time before assigning work.</p>
        </div>
        <div>
          <SkillsQr grid={qr} matrix={matrix_id} />
          <b>MATRIX/{matrix_id}</b>
        </div>
      </section>
    </div>
  );
}

export function MatrixOutput({
  owner,
  edition,
}: {
  owner: LeanOwner;
  edition: SkillsMatrixEdition;
}) {
  const { matrix_id, version, qr } = edition;
  const t = useUiText();
  async function fresh(signal: AbortSignal) {
    const data = await training.matrices(owner, { matrix_id }, signal);
    const current = data.selected;
    if (
      !owner.valid() ||
      !owner.supervise ||
      !current ||
      current.matrix_id !== matrix_id ||
      current.version !== version ||
      current.latest_version !== version ||
      current.definition.archived ||
      current.definition.name !== edition.definition.name ||
      current.qr?.join('/') !== qr?.join('/')
    )
      throw new UiFailure('Refresh the matrix before printing or exporting.');
    return data;
  }
  return (
    <div className="lean-stack tight">
      <div className="lean-line">
        <span>
          {t('Export the whole saved team with skill levels, planned dates and staffing gaps.')}
        </span>
        <ExcelExport
          source={edition}
          workbook={async (signal) => matrixWorkbook(await fresh(signal))}
          title={t('Export this matrix and staffing gaps')}
        />
      </div>
      {!!qr?.length && <LiveBoard owner={owner} edition={edition} fresh={fresh} />}
      {!!qr?.length && (
        <details className="lean-panel sm-guide">
          <summary>{t('Print a station QR code')}</summary>
          <p>
            {t(
              'The code identifies the matrix. It grants no access. Check that the matrix title is suitable for a shared station. Use Station display for anonymous totals.',
            )}
          </p>
          <div className="lean-preview">
            <MatrixLabel edition={edition} />
          </div>
          <LeanPrint
            owner={owner}
            verify={async (signal) => {
              await fresh(signal);
            }}
          >
            <MatrixLabel edition={edition} />
          </LeanPrint>
        </details>
      )}
    </div>
  );
}
