import type { UiText } from '../interfaceLanguage';
import { UiFailure, formatUi } from '../interfaceLanguage/issue';
import type { SkillsMatrices } from '../generated/types.gen';
import type { ExcelWorkbook } from '../excelWorkbook';
import { addDays } from '../skillsTools';

const incomplete =
  'The activity totals are incomplete. Refresh training analytics and check the service date.';

export function analyticsRows(
  data: SkillsMatrices,
  t: UiText = (key) => key,
): [string, number, string][] {
  const { analytics: a, today } = data;
  if (
    !a ||
    data.next_offset !== null ||
    !/^\d{4}-\d{2}-\d{2}$/.test(today) ||
    !Number.isFinite(Date.parse(data.checked_at)) ||
    addDays(today, 0) !== today ||
    a.since !== addDays(today, -29) ||
    a.expires_through !== addDays(today, 30) ||
    a.recent_assessments > a.assessments ||
    a.planned > a.active_targets ||
    a.past_plan > a.planned ||
    a.expiring + a.expired > a.active_targets
  )
    throw new UiFailure(incomplete);
  const rows: [string, number, string][] = [
    [
      t('Past plan'),
      a.past_plan,
      formatUi(t('Open bookings before {date}. Check whether the session happened.'), {
        date: today,
      }),
    ],
    [
      t('Planned training'),
      a.planned,
      t('All unfinished dates, including past plans. One person and skill per booking.'),
    ],
    [t('Expired'), a.expired, formatUi(t('Latest result expired before {date}.'), { date: today })],
    [
      t('Expires in 30 days'),
      a.expiring,
      formatUi(t('Expiry from {from} through {to}, including both dates.'), {
        from: today,
        to: a.expires_through,
      }),
    ],
    [
      t('Active targets'),
      a.active_targets,
      t('One current target per person and skill, even when several matrices use it.'),
    ],
    [t('Active people'), a.active_people, t('Saved profiles, including people without sign-ins.')],
    [
      t('People added in 30 days'),
      a.recent_people,
      formatUi(
        t('First profile saved from {from} through {to}. Restores and edits do not add people.'),
        { from: a.since, to: today },
      ),
    ],
    [
      t('Assessments in 30 days'),
      a.recent_assessments,
      formatUi(t('Results entered from {from} through {to}, including renewals.'), {
        from: a.since,
        to: today,
      }),
    ],
    [
      t('All assessments'),
      a.assessments,
      t('One entry per recorded result, including lower levels and archived records.'),
    ],
    [
      t('Completed courses'),
      a.course_completions,
      t(
        'Assignments with all items complete. Their individual results also appear in assessments.',
      ),
    ],
  ];
  if (rows.some(([, count]) => !Number.isSafeInteger(count) || count < 0))
    throw new UiFailure(incomplete);
  return rows;
}

export function analyticsWorkbook(data: SkillsMatrices): ExcelWorkbook {
  return {
    name: 'Skills activity ' + data.today,
    sheets: [
      { name: 'Activity', columns: ['Measure', 'Count', 'Definition'], rows: analyticsRows(data) },
      {
        name: 'Scope',
        columns: ['Field', 'Value'],
        rows: [
          ['Scope', 'All Skills records in this service'],
          ['Service day', data.today],
          ['Checked at', data.checked_at],
          ['Recent activity from', data.analytics!.since],
          ['Upcoming expiries through', data.analytics!.expires_through],
        ],
      },
    ],
  };
}
