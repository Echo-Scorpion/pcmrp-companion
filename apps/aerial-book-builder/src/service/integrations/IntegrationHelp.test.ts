import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { IntegrationHelp } from './IntegrationHelp';

it('includes human-reviewed examples and all eight scoped read tools in Settings', () => {
  const html = renderToStaticMarkup(createElement(IntegrationHelp));
  for (const command of [
    'find_inventory',
    'part_details',
    'explain_demand',
    'work_order_components',
    'find_procedures',
    'procedure_steps',
    'skills_coverage',
    'kanban_card',
    'connection_info',
  ])
    expect(html).toContain(command);
  expect(html).toContain('start_step');
  expect(html).toContain('observed_at');
  expect(html).toContain('Skills supervisor');
  expect(html).toContain('up to four');
});

it('documents every supported method and permission without adding an execution surface', () => {
  const html = renderToStaticMarkup(createElement(IntegrationHelp));
  for (const path of [
    '/users/access',
    '/lean/procedures',
    '/lean/procedure',
    '/lean/cards',
    '/lean/skills',
    '/lean/skills-roster',
    '/lean/skills-people',
    '/lean/skills-courses',
    '/lean/skills-matrices',
    '/lean/skills-course',
    '/lean/skills-plan',
    '/lean/skills-assign',
    '/lean/save-procedure',
    '/lean/sop-lifecycle',
    '/lean/sop-set-archived',
    '/lean/sop-insights',
    '/lean/skills-report',
    '/lean/assess',
    '/lean/save-cards',
  ])
    expect(html).toContain('>' + path + '<');
  expect(html).toContain('Windows');
  expect(html).toContain('supervisor');
  expect(html).toContain('same Prepared');
  expect(html).toContain('kanban_submitted');
  // Keep all fifteen original examples plus the twelve reviewed revision examples.
  expect(html.match(/<pre>/g)).toHaveLength(27);
  for (const [group, count] of [
    ['procedure-details', 2],
    ['training-records', 6],
    ['kanban-cards', 4],
  ] as const) {
    const section = html.split('aria-labelledby="' + group + '"')[1]?.split('</section>')[0];
    expect(section?.match(/<pre>/g), group).toHaveLength(count);
  }
  const inputs = html.match(/<input\b[^>]*>/g);
  expect(inputs).toHaveLength(1);
  expect(inputs?.[0]).toContain('type="search"');
  expect(inputs?.[0]).toContain('aria-label="Find a method or example"');
  expect(html).not.toMatch(
    /<button|<form|<textarea|<select|href=|\/lean\/review-procedure|\/lean\/refill/,
  );
});

it('tells a supervisor how to review a procedure archive separately from the release', () => {
  const html = renderToStaticMarkup(createElement(IntegrationHelp));
  for (const term of [
    'archived_procedures(search, offset)',
    'procedure_status(procedure_id)',
    'set_procedure_archived',
    'approved revision',
    'archive version',
    'blockers',
    '160 characters',
  ])
    expect(html).toContain(term);
});

it('distinguishes reviewed course edits and a signed assignment preview from issuing a pass', () => {
  const html = renderToStaticMarkup(createElement(IntegrationHelp));
  for (const term of [
    'courses()',
    'course(course_id)',
    'training_items(search, offset)',
    'Courses and assignments',
    'create_course',
    'revise_course',
    'set_course_archived',
    'assign_course',
    'individual plan',
    'station_pass',
    'signed preview',
    'answer keys',
    'assignment codes',
  ])
    expect(html).toContain(term);
});

it('shows the exact old and new review steps beside three scoped revision examples', () => {
  const html = renderToStaticMarkup(createElement(IntegrationHelp));
  for (const term of [
    'retired_cards(search, offset)',
    'prepare_revision',
    'before()',
    'change()',
    'submit_reviewed_revision',
    'PreparedRevision',
    'revise_step',
    'update_profile',
    'update_card',
    'expected_revision',
    'expected_version',
    'expected_policy',
    'operator',
    'supplier terms',
    'archive or restore',
    'Disconnect',
  ])
    expect(html).toContain(term);
});

it('keeps release, review, audit and step batch actions distinct', () => {
  const html = renderToStaticMarkup(createElement(IntegrationHelp));
  for (const term of [
    'profile(employee_id)',
    'find_profiles(search, offset)',
    'card(card_id)',
    'pending_procedures(search, offset)',
    'procedure_history(procedure_id, offset)',
    'procedure_skills(procedure_id)',
    'procedure_activity(scope, page)',
    'procedure_audit(scope, record_ids)',
    'next_page',
    'prepare_procedure_batch',
    'edit_steps',
    'protected',
    '50',
    'separately',
    'Insert a step',
    'Move a step',
    'Remove a step',
  ])
    expect(html).toContain(term);
});
