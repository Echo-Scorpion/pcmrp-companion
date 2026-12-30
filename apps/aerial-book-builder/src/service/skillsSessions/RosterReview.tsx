import { useUiText } from '../interfaceLanguage';
import type { LeanOwner } from '../leanClient';
import { Portrait } from '../skillsEvidence/FileControls';
import { profileDetails, type assignmentRoster } from './roster';

const labels = {
  unavailable: 'Missing, archived or repeated ID',
  unsaved: 'Save this record in People',
  blocked: 'Review this sign-in in People',
  slipNeeded: 'Needs a sign-in or station slip',
  target: 'Targets only',
  account: 'Account access',
  slip: 'Private station slip',
} as const;

export function RosterReview({
  rows,
  owner,
}: {
  rows: ReturnType<typeof assignmentRoster>;
  owner: LeanOwner;
}) {
  const t = useUiText();
  if (!owner.supervise || !owner.valid()) return null;
  const blocked = rows.filter(({ ready }) => !ready);
  return (
    <div className="lean-stack tight">
      <strong>
        {t('Ready for preview')} · {rows.length - blocked.length} {t('of')} {rows.length}
      </strong>
      <div className="lean-scroll skills-preview-targets">
        <table className="lean-table" aria-label={t('Class roster')}>
          <thead>
            <tr>
              <th>{t('Employee')}</th>
              <th>
                {t('Station')} / {t('Shift')}
              </th>
              <th>{t('Training access')}</th>
            </tr>
          </thead>
          <tbody>
            {[...blocked, ...rows.filter(({ ready }) => ready)].map(
              ({ person, id, status, ready }, i) => (
                <tr key={id + '/' + i}>
                  <th scope="row">
                    {person ? person.employee + ' · ' : ''}
                    {id}
                    {person?.details && <small>{profileDetails(person, t('Clock'))}</small>}
                    {person?.has_photo && person.version !== '0' && (
                      <Portrait
                        key={person.employee_id + '/' + person.version}
                        owner={owner}
                        version={person.version}
                        employee={person.employee_id}
                        name={person.employee}
                      />
                    )}
                  </th>
                  <td>{person ? person.station + ' / ' + person.shift : '—'}</td>
                  <td className={ready ? '' : 'lean-alert'}>{t(labels[status])}</td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
