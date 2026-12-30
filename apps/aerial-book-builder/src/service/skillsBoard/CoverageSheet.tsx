import { addDays } from '../skillsTools';
import type { Coverage } from './coverage';

type Props = { coverage: Coverage; checkedAt: string };
type Row = Coverage['shifts'][number]['rows'][number];
const labels = ['Skill', 'Qualified', 'Staffing', 'Targets met', 'Planned', 'Expires in 30 days'];

function SkillRow({ row }: { row: Row }) {
  const { qualified, minimum, level, shortage, met, required, overdue, scheduled, expiring } = row;
  const gaps = required - met;
  return (
    <tr>
      <th scope="row">
        {row.skill}
        <small>{row.skill_id}</small>
      </th>
      <td data-label={labels[1]}>
        {minimum ? (
          <>
            <strong>
              {qualified} of {minimum}
            </strong>
            <small>Level {level}+</small>
          </>
        ) : (
          '—'
        )}
      </td>
      <td data-label={labels[2]} className={shortage ? 'lean-alert' : minimum ? 'lean-good' : ''}>
        {minimum ? (
          <>
            <strong>{shortage ? shortage + ' more needed' : 'Covered'}</strong>
            <progress
              aria-label={row.skill + ' staffing at level ' + level + ' or higher'}
              value={Math.min(qualified, minimum)}
              max={minimum}
            />
          </>
        ) : (
          'No minimum'
        )}
      </td>
      <td data-label={labels[3]}>
        {required ? (
          <>
            <strong>
              {met} of {required}
            </strong>
            <small>
              {gaps ? gaps + (gaps === 1 ? ' gap' : ' gaps') : 'All met'}
              {overdue > 0 && <span className="lean-alert"> · {overdue} overdue</span>}
            </small>
          </>
        ) : (
          'No targets'
        )}
      </td>
      <td data-label={labels[4]}>{scheduled}</td>
      <td data-label={labels[5]} className={expiring ? 'lean-alert' : ''}>
        {expiring}
      </td>
    </tr>
  );
}

export function CoverageSheet({ coverage, checkedAt }: Props) {
  const { today, shifts } = coverage;
  return (
    <div className="skills-coverage-sheet">
      {shifts.map(({ station, shift, openCourses, waiting, rows }) => (
        <table key={JSON.stringify([station, shift])} aria-label={station + ' / ' + shift}>
          <colgroup>
            {labels.map((label) => (
              <col key={label} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th colSpan={labels.length}>
                <div className="skills-shift">
                  <h3>
                    {station} · {shift}
                  </h3>
                  <span>
                    Open courses <b>{openCourses}</b>
                  </span>
                  <span className={waiting ? 'lean-alert' : ''}>
                    Pending trainer checks <b>{waiting}</b>
                  </span>
                </div>
                <p className="skills-paper-date">
                  Skills coverage · {today} · Checked {checkedAt} local · Advisory only
                </p>
              </th>
            </tr>
            <tr>
              {labels.map((label) => (
                <th scope="col" key={label}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <SkillRow key={row.skill_id} row={row} />
            ))}
          </tbody>
        </table>
      ))}
      <p>
        Only current qualifications count toward staffing. Personal targets can be higher. Expiries
        include {today} through {addDays(today, 30)}. Training does not release work.
      </p>
    </div>
  );
}
