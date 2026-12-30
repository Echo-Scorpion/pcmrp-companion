import { useUiText } from './interfaceLanguage';
import { lazy, Suspense, useLayoutEffect, useRef, type ReactNode } from 'react';
import {
  BookOpen,
  Bell,
  CalendarCheck,
  ChartColumn,
  ClipboardList,
  GraduationCap,
  TableProperties,
  Users,
  Plus,
} from 'lucide-react';
import type { LeanOwner } from './leanClient';
import { LeanHeading } from './LeanShared';
import type { SkillCoverage, SkillTarget, SkillsGroup } from './generated/types.gen';
import type { CourseReview, SkillsFilter } from './skillsClient';
import { SkillsPeople } from './SkillsPeople';
import { SkillsCourses, SkillsEditor } from './SkillsCourses';
import { SkillsAssign, SkillsSlips } from './SkillsAssign';
import { SkillsReplacement } from './SkillsReplacement';
import { SkillsQueue, SkillsMine } from './SkillsQueue';
import { SkillsLesson } from './SkillsLesson';
import { SkillsReportView } from './SkillsReport';
import { SkillsGroups } from './SkillsGroups';
import { SessionPage } from './skillsSessions/SessionPage';
import { TaskAlerts } from './tasks/TaskAlerts';
import type { OpenProcedure } from './skillsMatrices/ProcedureHeading';

const NamedMatrices = lazy(() => import('./skillsMatrices/NamedMatrices'));
const tabs = {
  matrix: ['Matrix', ClipboardList],
  matrices: ['Named matrices', TableProperties],
  courses: ['Courses', BookOpen],
  queue: ['Assignments', CalendarCheck],
  people: ['People', Users],
  groups: ['Groups & sessions', Users],
  report: ['Coverage & history', ChartColumn],
  mine: ['My training', GraduationCap],
} as const;
type Tab = keyof typeof tabs;
type AssignmentRoute = { view: 'queue'; course?: string; employee?: string };
type ReportRoute = { view: 'report'; filter?: SkillsFilter; courseRecordsAt?: number };

export type SkillsRoute = (
  | { view: 'matrix' | 'people' | 'courses' | 'mine' }
  | { view: 'reminders'; fromMatrices?: boolean }
  | {
      view: 'matrices';
      owned?: boolean;
      id?: string;
      version?: string;
      edit?: 'new' | 'edit' | 'copy';
    }
  | { view: 'groups'; groupId?: string; sessionId?: string; reviewSession?: string }
  | AssignmentRoute
  | ReportRoute
  | { view: 'editor'; course?: string; copy?: boolean; impact?: boolean }
  | { view: 'replacement'; course: string }
  | {
      view: 'assign';
      group?: SkillsGroup;
      matrix?: { matrix_id: string; version: string; name: string; employees: string[] };
      targetsOnly?: boolean;
      course?: string;
      employee?: string;
      station?: string;
      shift?: string;
      skill?: string;
    }
  | { view: 'slips'; codes: string[] }
  | {
      view: 'lesson';
      code: string;
      review: boolean;
      returnToGroup?: string;
      returnTo?: AssignmentRoute | ReportRoute;
      expected?: CourseReview;
    }
) & { notice?: string };
export type GoSkills = (route: SkillsRoute) => void;
export type TrainingProps = { owner: LeanOwner; go: GoSkills };
export type Destination<T extends SkillsRoute['view']> = Extract<SkillsRoute, { view: T }>;

export function SkillsNav({ view, go }: { view: Tab; go: GoSkills }) {
  const t = useUiText();
  return (
    <nav className="skills-tabs lean-actions" aria-label={t('Skills tools')}>
      {(Object.keys(tabs) as Tab[]).map((key) => {
        const [label, Icon] = tabs[key];
        return (
          <button
            key={key}
            type="button"
            aria-pressed={view === key}
            onClick={() => go({ view: key })}
          >
            <Icon size={16} aria-hidden />
            {t(label)}
          </button>
        );
      })}
    </nav>
  );
}

export function SkillsTraining({
  owner,
  route,
  go,
  openProcedure,
  openTarget,
  createTarget,
  appearance,
}: TrainingProps & {
  route: SkillsRoute;
  appearance: ReactNode;
  openProcedure?: OpenProcedure;
  openTarget: (row: SkillCoverage) => void;
  createTarget: (seed: SkillTarget) => void;
}) {
  const t = useUiText();
  const root = useRef<HTMLDivElement>(null);
  const name = route.view;
  useLayoutEffect(() => {
    const area = root.current?.closest('.lean-area');
    if (area) area.scrollTop = 0;
  }, [name]);
  if (route.view === 'reminders')
    return (
      <div ref={root} className="skills-training">
        <TaskAlerts
          owner={owner}
          trainingOnly
          openSchedule={owner.supervise ? () => go({ view: 'matrices', owned: true }) : undefined}
          back={() => go({ view: owner.supervise && route.fromMatrices ? 'matrices' : 'mine' })}
        />
      </div>
    );
  if (!owner.supervise && name !== 'mine' && (name !== 'lesson' || route.review)) return null;
  const props = { owner, go };
  function content() {
    switch (route.view) {
      case 'matrices':
        return (
          <Suspense fallback={<p role="status">{t('Opening matrices…')}</p>}>
            <NamedMatrices
              {...props}
              route={route}
              openProcedure={openProcedure}
              openTarget={openTarget}
              createTarget={createTarget}
            />
          </Suspense>
        );
      case 'people':
        return <SkillsPeople {...props} />;
      case 'groups':
        if (route.groupId && route.reviewSession)
          return <SessionPage {...props} groupId={route.groupId} sessionId={route.reviewSession} />;
        return <SkillsGroups {...props} route={route} />;
      case 'courses':
        return <SkillsCourses {...props} />;
      case 'editor':
        return <SkillsEditor {...props} route={route} />;
      case 'assign':
        return <SkillsAssign {...props} route={route} />;
      case 'replacement':
        return <SkillsReplacement {...props} course={route.course} />;
      case 'queue':
        return <SkillsQueue {...props} route={route} />;
      case 'slips':
        return <SkillsSlips {...props} codes={route.codes} />;
      case 'mine':
        return <SkillsMine {...props} />;
      case 'lesson':
        return <SkillsLesson {...props} route={route} />;
      case 'report':
        return (
          <SkillsReportView
            {...props}
            openTarget={openTarget}
            initial={route.filter}
            courseRecordsAt={route.courseRecordsAt}
          />
        );
    }
  }
  const parent: Tab =
    route.view === 'lesson'
      ? route.review
        ? 'queue'
        : 'mine'
      : route.view === 'assign' || route.view === 'slips'
        ? 'queue'
        : route.view === 'editor' || route.view === 'replacement'
          ? 'courses'
          : route.view;
  const title =
    route.view === 'lesson'
      ? route.review
        ? 'Check training'
        : 'My course'
      : route.view === 'assign'
        ? 'Assign training'
        : route.view === 'slips'
          ? 'Training slips'
          : route.view === 'replacement'
            ? 'Affected learners'
            : route.view === 'editor'
              ? route.course && !route.copy
                ? 'Edit course'
                : 'New course'
              : tabs[parent][0];
  return (
    <div ref={root} className="skills-training">
      <LeanHeading
        title={t(title)}
        back={
          route.view === 'queue' && (route.course || route.employee)
            ? () => go({ view: route.course ? 'courses' : 'people' })
            : parent === route.view
              ? undefined
              : () => {
                  if (route.view === 'lesson' && route.returnToGroup)
                    go({ view: 'groups', groupId: route.returnToGroup });
                  else if (route.view === 'lesson' && route.review && route.returnTo)
                    go(route.returnTo);
                  else if (route.view === 'assign' && route.group)
                    go({ view: 'groups', groupId: route.group.group_id });
                  else go({ view: parent });
                }
        }
      >
        {appearance}
        {(name === 'mine' || (route.view === 'matrices' && !route.edit && !route.id)) && (
          <button
            type="button"
            onClick={() => go({ view: 'reminders', fromMatrices: name === 'matrices' })}
          >
            <Bell size={16} aria-hidden />
            {t('Training reminders')}
          </button>
        )}
        {name === 'courses' && (
          <button type="button" className="lean-primary" onClick={() => go({ view: 'editor' })}>
            <Plus size={16} />
            {t('New course')}
          </button>
        )}
        {name === 'queue' && (
          <button type="button" className="lean-primary" onClick={() => go({ view: 'assign' })}>
            <Plus size={16} />
            {t('Assign course')}
          </button>
        )}
      </LeanHeading>
      {owner.supervise && parent === route.view && <SkillsNav view={parent} go={go} />}
      <div className="lean-body lean-stack" key={JSON.stringify(route)}>
        {route.notice && (
          <p role="status" className="lean-confirm">
            {route.notice}
          </p>
        )}
        {content()}
      </div>
    </div>
  );
}
