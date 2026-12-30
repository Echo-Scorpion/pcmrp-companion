import { BookOpen } from 'lucide-react';
import { tools } from '../agentTools';
import examples from './examples.json';
import revisions from './revisionExamples.json';
import courses from './courseExamples.json';
import lifecycle from './lifecycleExamples.json';
import steps from './stepExamples.json';
import { ReferenceSearch, ReviewedExamples } from './IntegrationExamples';
import './integrationHelp.css';

const reads = [
  [
    'procedures(search, offset)',
    '/lean/procedures',
    'Procedures',
    'Approved IDs, titles, stations and revisions.',
  ],
  [
    'procedure_text(source)',
    '/lean/procedure',
    'Procedures supervisor with output access',
    'Use a procedure ID and current approved revision. Returns step text and warnings. Holds and changed links stop the read.',
  ],
  [
    'procedure_status(procedure_id)',
    '/lean/sop-lifecycle',
    'Procedures supervisor',
    'Check one current approval or archived copy. Read its approved revision, archive version, reason and blockers before preparing a change.',
  ],
  [
    'archived_procedures(search, offset)',
    '/lean/sop-lifecycle',
    'Procedures supervisor',
    'Find an archived procedure to restore. Use the latest archive version, even if its approved revision stayed the same.',
  ],
  [
    'pending_procedures(search, offset)',
    '/lean/procedures',
    'Procedures supervisor',
    'See drafts and reviews in progress. Use procedures for approved releases.',
  ],
  [
    'procedure_history(procedure_id, offset)',
    '/lean/procedure',
    'Procedures supervisor',
    'See change dates, statuses, approval counts and re-verification flags across revisions.',
  ],
  [
    'procedure_activity(scope, page)',
    '/lean/sop-insights',
    'Procedures supervisor',
    'Choose a procedure_id or leave it empty for all visible work. Set start_date and end_date together or omit both for all history since 2000. Start with no page, then follow next_page. Count reads, runs, feedback and deadlines separately. Only a matching task ID and due date link a run to a schedule.',
  ],
  [
    'procedure_audit(scope, record_ids)',
    '/lean/sop-insights',
    'Procedures supervisor',
    'Use the same scope and up to 100 activity record IDs for timing, quantities, passed steps and failures. Missing records stop the lookup. Names and schedules are private.',
  ],
  [
    'procedure_skills(procedure_id)',
    '/lean/skills-report',
    'Skills supervisor with Procedures access',
    'Check current and archived targets linked to this procedure. Exclude archived targets when reporting active coverage.',
  ],
  [
    'profiles()',
    '/lean/skills-roster',
    'Skills supervisor',
    'Employee IDs, names, stations, shifts, archive status and versions. No sign-in links or photos.',
  ],
  [
    'profile(employee_id)',
    '/lean/skills-roster',
    'Skills supervisor',
    'Read one exact training profile and version. A training profile can exist without a sign-in.',
  ],
  [
    'find_profiles(search, offset)',
    '/lean/skills-roster',
    'Skills supervisor',
    'Search the authorized roster by employee ID, name, station or shift. Check the archive flag. Each page displays up to 50 results.',
  ],
  [
    'skills(search, offset)',
    '/lean/skills',
    'Skills supervisor',
    'Skill targets, levels, gaps, current procedure revisions, version and signature requirement.',
  ],
  [
    'courses()',
    '/lean/skills-courses',
    'Skills supervisor',
    'List visible courses, revisions, archive status and progress totals. Choose a course ID from this list.',
  ],
  [
    'course(course_id)',
    '/lean/skills-courses',
    'Skills supervisor',
    'Read the current edition with its activities, levels and evidence requirements. Quiz answer keys and individual employee records are excluded. Linked procedures also need Procedures access.',
  ],
  [
    'training_items(search, offset)',
    '/lean/skills-matrices',
    'Skills supervisor',
    'Find course activities, independent skills and approved subjects in a matrix. Check active target counts, course revision and any procedure link.',
  ],
  [
    'card(card_id)',
    '/lean/cards',
    'Kanban',
    'Find one active card and verify its exact ID, part number, stock unit, location and version.',
  ],
  [
    'cards(search, offset)',
    '/lean/cards',
    'Kanban',
    'Active cards, bins and quantities. Supervisors also see the policy revision and review requirement.',
  ],
  [
    'retired_cards(search, offset)',
    '/lean/cards',
    'Kanban supervisor',
    'Read the retired card and its version before proposing a restoration. Check the part, both bin locations and stock units with the team.',
  ],
] as const;

const moreReads = [
  [
    'find_procedures(scope, offset)',
    '/lean/procedures',
    'Procedures supervisor',
    'Combine site, folder, tag, station, step text, author, owner and date filters. Choose draft, reviewing or returned to check work in progress. Use archived_procedures for withdrawn copies.',
  ],
  [
    'procedure_by_title(title)',
    '/lean/procedures',
    'Procedures supervisor with output access',
    'An exact title ignores case and treats & literally. If two releases share a title, choose the intended ID and revision from find_procedures.',
  ],
  [
    'procedure_configuration(source)',
    '/lean/procedure',
    'Procedures supervisor with output access',
    'Read one current approved revision to check print settings, steps, planned time and attachments.',
  ],
  [
    'procedure_attachment(source, step, attachment)',
    '/lean/sop-media',
    'Procedures supervisor with output access',
    'Count the steps and attachments from one. Count the inline photo first. Use the current approval and check the file type and size. This cannot retrieve private training evidence.',
  ],
  [
    'procedure_assignments(procedure_id, offset)',
    '/lean/task-board',
    'Procedures supervisor',
    'Check scheduled work, who is responsible, missed dates and holds. Omit the ID to look across all visible tasks.',
  ],
  [
    'people(filter)',
    '/lean/skills-roster',
    'Skills supervisor',
    'Find active staff by site, department, shift, tag or clock number. Names allow spelling mistakes. Check the ID before updating someone.',
  ],
  [
    'defined_skills(filter)',
    '/lean/skills-library',
    'Skills supervisor',
    'Find independent skill definitions before assigning a learner. Check site and version.',
  ],
  [
    'training_records(filter)',
    '/lean/skills-register',
    'Skills supervisor',
    'Filter by learner, skill, matrix, course, procedure, level or expiry. A skill can appear in several matrices. Count distinct employee and skill pairs to avoid double counting.',
  ],
  [
    'course_directory(filter)',
    '/lean/skills-courses',
    'Skills supervisor',
    'Choose a course ID, title or skill, then narrow by creation or change date. Use archived to include retired editions in a separate search.',
  ],
  [
    'find_cards(filter, offset)',
    '/lean/cards',
    'Kanban supervisor',
    'Find cards by status and setup details. For date filters, both days are included in UTC. Follow next_offset to continue.',
  ],
  [
    'card_configuration(card_id)',
    '/lean/cards',
    'Kanban supervisor',
    'Read the approved release, design and exact bin settings. If has_supplier is true and terms are hidden, ask a buyer to review them. Hidden terms are not blank.',
  ],
] as const;

const changes = [
  {
    name: 'Propose a procedure',
    path: '/lean/save-procedure',
    access: 'Procedures supervisor',
    example: examples.procedure,
    rule: 'New IDs only. Supply one to 40 steps. A folder, up to eight tags and up to two reviewer IDs are optional unless a review rule requires them. Existing rules still apply.',
    result: 'draft',
  },
  {
    name: 'Create a training profile',
    path: '/lean/skills-people',
    access: 'Skills supervisor',
    example: examples.profile,
    rule: 'Creates one unlinked employee profile at version one. This saves a record immediately. It gives the person no sign-in or access.',
    result: 'saved',
  },
  {
    name: 'Record a skills observation',
    path: '/lean/assess',
    access: 'Skills supervisor',
    example: examples.observation,
    rule: 'Records a supervised observation immediately. Check the existing target version, level from 0 to 4 and actual assessment date. An expiry date is optional. A linked target needs Procedures access and its current approved revision. Complete witnessed assessments in Skills.',
    result: 'assessed',
  },
  {
    name: 'Submit a Kanban card for review',
    path: '/lean/save-cards',
    access: 'Kanban supervisor',
    example: examples.kanban,
    rule: 'New card IDs only. Use buy, make or move. Send quantities as decimal strings. Check the current policy revision first. The client refuses to submit when review is optional or the policy changed.',
    result: 'kanban_submitted',
  },
] as const;

const edits = [
  {
    name: 'Revise an approved step',
    access: 'Procedures supervisor',
    rule: 'Use the current approved revision and one step number, starting at 1. Change the instruction and expected result together. A draft keeps the original warnings and named reviewers. The floor sees the previous release until approval. For translations, linked or formatted steps and special review routes, use the procedure editor.',
    result: 'draft',
    example: revisions.procedure,
  },
  {
    name: 'Update an unlinked profile',
    access: 'Skills supervisor',
    rule: 'Confirm the employee ID, name, station and shift. Saving takes effect immediately. Use People for linked accounts. Clock numbers, portraits and existing evidence stay on the employee record.',
    result: 'saved',
    example: revisions.profile,
  },
  {
    name: 'Revise a Kanban card',
    access: 'Kanban supervisor',
    rule: 'Match the part, stock unit, card version and policy. Enter the area, first bin and exact decimal quantities. Keep the second bin and design. Use Kanban for supplier terms, pending reviews and open refills. A second person must approve the proposal.',
    result: 'kanban_submitted',
    example: revisions.kanban,
  },
] as const;

const courseExamples = [
  {
    name: 'Create a course',
    example: courses.create,
    rule: 'Choose a new ID and up to 20 different skills. Use self, trainer or quiz. A quiz needs two to six choices per question. Count the correct choice from zero. Keep answer keys private.',
  },
  {
    name: 'Revise course details',
    example: courses.edit,
    rule: 'Change the title, description, minutes or instructions for listed skill IDs. The new edition keeps existing questions, evidence rules and levels. Prior assignments stay on their original revision.',
  },
  {
    name: 'Assign a course',
    example: courses.assign,
    rule: 'Start with an active revision and up to 100 employee IDs. Compare every person, shift, skill, target and due date in the signed preview. A changed roster, open assignment or individual plan requires another review in Skills.',
  },
  {
    name: 'Archive or restore a course',
    example: courses.archive,
    rule: 'Use the current version and set archived to true to stop new assignments. Set it to false on the latest archived version to restore. Existing training records remain available.',
  },
] as const;

export function IntegrationHelp() {
  return (
    <section className="integration-help" aria-labelledby="integration-heading">
      <header className="settings-title">
        <div>
          <h2 id="integration-heading">
            <BookOpen size={19} aria-hidden /> Integration API
          </h2>
          <p>Windows · companion-v1 · Developer reference</p>
        </div>
      </header>
      <p>
        Connect a trusted tool through <code>pcmrp_pilot_client::integration</code>. This page
        displays examples only. Opening it grants no access and sends no requests.
      </p>
      <p>
        Choose a read below for a report. Use <strong>Agent connections</strong> for temporary
        read-only MCP access. To change a record, start with <strong>Review a change</strong> or{' '}
        <strong>Update an existing record</strong> in this reference.
      </p>
      <ReferenceSearch />
      <details>
        <summary>Connect and check permissions</summary>
        <ol>
          <li>
            Use the enrolled Windows account. Pass the approved service enrollment bytes, an
            independently approved SHA-256 digest and the expected service instance and Windows SID
            to <code>Integration::open</code>.
          </li>
          <li>
            The client checks <code>/users/access</code> for every operation. It requires the same
            actor and instance on the response and verifies the current system grants.
          </li>
          <li>
            All service calls use POST. The client supplies the contract, context and command ID.
            Keep enrollment, identity, credentials and destination settings out of incoming jobs.
          </li>
        </ol>
      </details>
      <h3>Read records</h3>
      <p>
        Start at offset 0. Follow <code>next_offset</code> until it is empty. Use an empty search to
        list visible records.
      </p>
      {[...reads, ...moreReads].map(([name, path, access, result]) => (
        <details key={name}>
          <summary>
            <code>{name}</code> · {access}
          </summary>
          <p>
            <code>{path}</code>
          </p>
          <p>{result}</p>
        </details>
      ))}
      <h3>Let an approved agent read records</h3>
      <p>
        Run <code>connection_info</code> in the local MCP client. Open{' '}
        <strong>Agent connections</strong> and enter the two-minute process code. Choose up to four
        tools. Keep that page open while the client reads. Choose <strong>Disconnect</strong> when
        finished. If the reply is lost, refresh approvals and revoke the exact connection.
      </p>
      <p>
        One session lasts up to ten minutes. It allows 30 reads, at most ten per minute. Approve
        only the information you can share with the agent and its provider. This example cannot
        start a connection.
      </p>
      {tools.map(([name, title, detail, input]) => (
        <details key={name}>
          <summary>
            <code>{name}</code> · {title}
          </summary>
          <p>{detail}</p>
          <p>
            Example input <code>{input}</code>
          </p>
        </details>
      ))}
      <p>
        For inventory and Work Orders, keep the returned <code>generation_id</code>,{' '}
        <code>policy_revision</code>, <code>business_date</code> and units. Supply the generation on
        a later part, demand or component lookup to check it has stayed current.
      </p>
      <p>
        For Procedures, Skills and Kanban, read the live <code>observed_at</code> time. To continue
        an approved procedure, pass <code>next_step</code> as <code>start_step</code> with the same
        revision. A missing page or changed revision requires a new lookup.
      </p>
      <p>
        Read tools cannot issue changes. A permission change stops affected reads. Request a new
        approval if access changes. A client may keep answers it already received.
      </p>
      <section aria-labelledby="integration-new">
        <h3 id="integration-new">Review a change</h3>
        <p>
          Parse one example as <code>Change</code> and call <code>prepare</code> locally. Have a
          person review the exact fields before calling <code>submit_reviewed</code>. Treat AI
          suggestions as untrusted proposals. Never send them directly to the service.
        </p>
        <p>
          These independent examples use fictional records. Use current versions from the relevant
          read. IDs are uppercase and may include digits, dashes, periods and underscores.
        </p>
        {changes.map(({ name, path, access, rule, result, example }) => (
          <details key={path}>
            <summary>
              {name} · {access}
            </summary>
            <p>
              <code>{path}</code> · Expected receipt <code>{result}</code>
            </p>
            <p>{rule}</p>
            <pre>
              <code>{JSON.stringify(example, null, 2)}</code>
            </pre>
          </details>
        ))}
      </section>
      <section aria-labelledby="integration-revisions">
        <h3 id="integration-revisions">Update an existing record</h3>
        <ol>
          <li>
            Read the existing record. Replace the sample IDs and versions with its exact values.
            Parse the input as <code>Revision</code> and call <code>prepare_revision</code>. This
            reads the current record without saving.
          </li>
          <li>
            Show the reviewer <code>before()</code> alongside <code>change()</code>. If they agree,
            pass that same <code>PreparedRevision</code> to <code>submit_reviewed_revision</code>.
            Any conflict requires a fresh comparison.
          </li>
          <li>
            To archive or restore an unlinked profile or card, change only <code>archived</code> or{' '}
            <code>retired</code>. Keep its other values unchanged. Include a reason for the card.
            Review any other edit separately.
          </li>
        </ol>
        {edits.map(({ name, access, rule, result, example }) => (
          <details key={name}>
            <summary>
              {name} · {access}
            </summary>
            <p>{rule}</p>
            <p>
              Expected receipt <code>{result}</code>
            </p>
            <pre>
              <code>{JSON.stringify(example, null, 2)}</code>
            </pre>
          </details>
        ))}
      </section>
      <section aria-labelledby="integration-steps">
        <h3 id="integration-steps">Review procedure steps</h3>
        <p>
          A Procedures supervisor can insert, move or remove plain steps. Count from one. For a
          move, give the final position. Keep at least one step and at most 40. Use the editor for
          protected content such as warnings, checks, pictures and critical steps.
        </p>
        <p>
          For one change, use <code>prepare_revision</code>. For several, pass up to 50 edits with
          distinct procedure IDs to <code>prepare_procedure_batch</code>. It reads each record when
          you reach it. Compare the old steps and proposed steps. Resolve or skip conflicts. Confirm
          each eligible draft separately with <code>submit_reviewed_revision</code>. Each draft
          still needs approval.
        </p>
        {(
          [
            ['Insert a step', steps.insert],
            ['Move a step', steps.move],
            ['Remove a step', steps.remove],
          ] as const
        ).map(([label, example]) => (
          <details key={label}>
            <summary>{label}</summary>
            <pre>
              <code>{JSON.stringify(example, null, 2)}</code>
            </pre>
          </details>
        ))}
      </section>
      <section aria-labelledby="integration-archive">
        <h3 id="integration-archive">Procedure archive</h3>
        <details>
          <summary>Archive or restore a procedure · Procedures supervisor</summary>
          <p>
            Check <code>procedure_status</code>. Resolve any blockers in Procedures. Copy the
            approved revision into <code>revision</code> and the archive version into{' '}
            <code>expected_version</code>. A first archive uses version zero.
          </p>
          <p>
            Set <code>archived</code> to true to withdraw the release or false to restore it. Give a
            reason of up to 160 characters. Compare <code>before()</code> with <code>change()</code>{' '}
            after <code>prepare_revision</code>. Confirming via{' '}
            <code>submit_reviewed_revision</code> calls <code>/lean/sop-set-archived</code>. A{' '}
            <code>recorded</code> receipt advances the archive version and keeps the original
            release and its history.
          </p>
          <pre>
            <code>{JSON.stringify(lifecycle.archive, null, 2)}</code>
          </pre>
        </details>
      </section>
      <section aria-labelledby="integration-courses">
        <h3 id="integration-courses">Courses and assignments</h3>
        <p>
          As a Skills supervisor, use <code>prepare_revision</code> and compare{' '}
          <code>before()</code> with <code>change()</code>. Only call{' '}
          <code>submit_reviewed_revision</code> after a person confirms. Course changes save
          immediately through <code>/lean/skills-course</code>. Use Skills for managed documents.
        </p>
        <p>
          For an assignment, preparation reads <code>/lean/skills-plan</code>. Submission sends the
          same reviewed plan to <code>/lean/skills-assign</code>. Keep the returned assignment codes
          private. This action never issues a sign-in, pass or email. Leave{' '}
          <code>station_pass</code> false for a signed-in class. Choose true only for planned
          station use and arrange access separately in Skills.
        </p>
        {courseExamples.map(({ name, rule, example }) => (
          <details key={name}>
            <summary>{name}</summary>
            <p>{rule}</p>
            <pre>
              <code>{JSON.stringify(example, null, 2)}</code>
            </pre>
          </details>
        ))}
      </section>
      <ReviewedExamples />
      <h3>Recover a missing response</h3>
      <p>
        After an unconfirmed result, check the record before retrying. Retain the same Prepared or
        PreparedRevision value so the command ID, actor and fields stay identical. No automatic
        retry occurs. If the value was lost, reconcile the record in Companion before preparing
        anything else. Refresh on a conflict and stop on loss of access.
      </p>
    </section>
  );
}
