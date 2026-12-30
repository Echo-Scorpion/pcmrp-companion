import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { uiText, UiLanguageContext } from './index';
import { SkillGrid } from '../SkillGrid';
import type { SkillCoverage, SkillsMatrices } from '../generated/types.gen';
import type { SkillsAssignment } from '../skillsClient';
import { blankCourse, courseProblem, taskStatus } from '../skillsTools';
import { skillReasons } from '../skillCoverage';
import { analyticsRows, analyticsWorkbook } from '../skillsMatrices/analytics';
import { ExcelRows } from '../ExcelRows';
import { workbookProblem, type ExcelWorkbook } from '../excelWorkbook';
import { selectWorkbook } from '../excelSelection';
import { defaultStructure, structureProblem } from '../bomStructureExcel';
import { formatUi, issueText, UiFailure } from './issue';
import { fieldName, fieldPrompt } from '../procedureLanguage/fieldLabels';
import { compareContent } from '../procedureComparison/comparison';
import { groupRows, selectRows, outcome } from '../procedureInsights/report';
import { record, task } from '../procedureInsights/testData';
import { taskState, currentPage } from '../procedureImpact/impact';
import { copyState } from '../procedureCopies/model';
import { defaultSchedule, scheduleProblem } from '../tasks/taskDisplay';
import type { ImpactTask, ProcedureContent } from '../generated/types.gen';
import {
  bulkCards,
  cardProblem,
  catalogGroup,
  printNames,
  refillNames,
  supplierProblem,
} from '../kanbanCards';
import { quoteNoticeText, type QuoteNotice } from '../kanbanQuoteCheck';
import { reorderError } from '../kanbanMail/reorder';
import { displayChange } from '../procedureLibrary/batchDetails';

const es = uiText('es');
const en = uiText('en');
it('replaces named fields once and never interpolates the contents of employee or group data', () => {
  const name = 'Ready $& {group} {id}';
  const issue = new UiFailure('Include a reviewer from {group}.', { group: name });
  expect(issueText(issue, es)).toBe('Incluya a un revisor de ' + name + '.');
  expect(issueText(issue, en)).toBe('Include a reviewer from ' + name + '.');
  expect(formatUi('{name} {missing} {constructor}', { name })).toBe(
    name + ' {missing} {constructor}',
  );
  expect(issueText(new Error('Ready'), es)).toBe('Ready');
});
it('translates only owned translation fields and keeps the originals and numbering', () => {
  const row = { step: 'Step 7', field: 'Heading 2', required: true, original: 'Review $& {text}' };
  expect(fieldPrompt(row, en)).toBe('Translate “Review $& {text}”');
  expect(fieldPrompt(row, es)).toBe('Traducir «Review $& {text}»');
  expect(fieldName(row.step, es)).toBe('Paso 7');
  expect(fieldName(row.field, es)).toBe('Encabezado 2');
  expect(fieldName('Step clearance', es)).toBe('Step clearance');
  expect(fieldName('Instruction', es)).toBe('Instrucción');
  expect(fieldPrompt({ ...row, field: 'Choice 1' }, es)).toBe('Traducir opción · Review $& {text}');
  expect(fieldPrompt({ ...row, field: 'Detail 12' }, es)).toBe('Detalle traducido 12');
});
it('translates display options while keeping identical user-supplied words literal', () => {
  const values = { before: 'On', after: 'Off' };
  for (const label of ['Title', 'Folder', 'Station', 'Tags'] as const) {
    expect(displayChange({ label, ...values }, 'before', es)).toBe('On');
    expect(displayChange({ label, ...values }, 'after', es)).toBe('Off');
  }
  expect(displayChange({ label: 'Cover sheet', ...values }, 'before', es)).toBe('Activado');
  expect(displayChange({ label: 'Cover sheet', ...values }, 'after', es)).toBe('Desactivado');
});
it('localizes the row picker and selection errors without changing the selected workbook', () => {
  const name = 'Ready $& {sheet}';
  const source: ExcelWorkbook = {
    name: 'Sample',
    sheets: [
      {
        name,
        columns: ['On', 'Off'],
        rows: [
          ['Ready', 10],
          ['Names', 21],
        ],
      },
    ],
  };
  const choices = { [name]: { search: 'Ready', field: 0 } };
  const selected = selectWorkbook(source, choices, false, es);
  expect(selected.problem).toBeNull();
  expect(selected.data).toEqual(selectWorkbook(source, choices, false, en).data);
  expect(selected.data.sheets[0]).toEqual({ name, columns: ['On', 'Off'], rows: [['Ready', 10]] });
  const html = renderToStaticMarkup(
    createElement(
      UiLanguageContext.Provider,
      { value: 'es' },
      createElement(ExcelRows, { sheet: source.sheets[0], picked: new Set([0]) }),
    ),
  );
  expect(html).toContain('Filas de la vista previa de Ready $&amp; {sheet}');
  expect(html).toContain('Elegir fila 1 · Ready');
  expect(html).toContain('>On</th>');
  expect(selectWorkbook(source, { [name]: { columns: [] } }, false, es).problem).toBe(
    'Elija al menos una columna en ' + name + '.',
  );
  expect(
    workbookProblem({ ...source, sheets: [{ ...source.sheets[0], columns: ['', 'Off'] }] }, es),
  ).toBe('Revise los encabezados de columna en ' + name + '.');
});
it('checks the same BOM level limit in both languages', () => {
  const levels = { ...defaultStructure(), level: 'through' as const, depth: '0' };
  expect(structureProblem(levels, en)).toBe('Enter a whole number of levels from 1 to 128.');
  expect(structureProblem(levels, es)).toBe('Ingrese un número entero de niveles entre 1 y 128.');
  expect(structureProblem({ ...levels, depth: '128' }, es)).toBeNull();
});
it('compares owned choices in Spanish and keeps a literal title that matches a choice', () => {
  const prior: ProcedureContent = {
    procedure_id: 'TEST',
    title: 'Yes',
    station: 'Off',
    language: 'en',
    revision_note: 'On',
    requires_reverification: true,
    steps: [{ title: 'On', instruction: 'Ready', expected: 'Off' }],
  };
  const next = { ...prior, title: 'No', requires_reverification: false };
  const localized = compareContent(prior, next, [], [], es);
  expect(localized.rows).toEqual(compareContent(prior, next).rows);
  expect(localized.details).toContainEqual({ field: 'Título', before: 'Yes', after: 'No' });
  expect(localized.details).toContainEqual({
    field: 'Regla de nueva verificación',
    before: 'Sí',
    after: 'No',
  });
});
it('keeps the same selected report group when the revision wording and outcomes change languages', () => {
  const rows = [
    record({
      title: 'Waiting for restart',
      operator_name: 'On',
      actor: { name: 'Ready', sid: '7' },
      failed: [1],
      critical_failed: [1],
    }),
    record({ revision: '2' }),
  ];
  const english = groupRows(rows, 'instruction', en);
  const spanish = groupRows(rows, 'instruction', es);
  expect(spanish.map((row) => row.key)).toEqual(english.map((row) => row.key));
  expect(spanish.find((row) => row.name === 'Waiting for restart')?.note).toBe('GAUGE · Rev. 1');
  const key = english.find((row) => row.name === 'Waiting for restart')!.key;
  expect(
    selectRows(rows, { sid: '', search: '' }, { metric: 'runs', by: 'instruction', key }),
  ).toEqual([rows[0]]);
  expect(groupRows([rows[0]], 'operator', es)[0]).toMatchObject({
    name: 'On',
    note: 'Registrado por Ready',
  });
  expect(outcome(rows[0], es)).toBe('Fallo crítico · Bloqueo abierto');
  expect(outcome({ ...rows[0], resolved_at: '2026-12-02T17:00:00Z' }, es)).toBe(
    'Fallo crítico · Bloqueo resuelto',
  );
  expect(outcome(task({ action: 'failed', resolved: true }), es)).toBe(
    'Fuera de plazo · Se requiere otra comprobación',
  );
});
it('distinguishes a missed check from a hold or recheck, including expired result pages', () => {
  const missed = { missed: true, was_started: false } as ImpactTask;
  expect(taskState(missed, es)).toBe('Vencido · Sin iniciar');
  expect(taskState({ ...missed, held: true }, es)).toBe('Fuera de plazo · En espera');
  expect(taskState({ ...missed, recheck: true }, es)).toBe('Fuera de plazo · Volver a comprobar');
  expect(currentPage('copies', { copy_offset: 20 }, 0, es)).toBe('Cambió la lista');
  const copy = {
    status: 'issued' as const,
    revision: '4',
    current: '4',
    held: false,
    replace: false,
  };
  expect(es(copyState(copy).label)).toBe('Pendiente de colocación');
  expect(es(copyState({ ...copy, held: true }).label)).toBe('En espera');
  expect(es(copyState({ ...copy, status: 'withdrawn' }).label)).toBe('Retirado');
  const now = '2027-02-01T05:30:00Z';
  const schedule = defaultSchedule(now, 'America/Chicago');
  expect(scheduleProblem(schedule, now, es)).toBe('');
  expect(scheduleProblem({ ...schedule, every: 0 }, now, es)).toBe('Elija un intervalo de 1 a 52.');
});
it('keeps imported Kanban data and tag groups separate from translated status labels', () => {
  const line = [
    'rack-3',
    'p-1',
    'On',
    'EA',
    '20',
    '40',
    'Ready',
    'B-12',
    'B-14',
    'Buy',
    'Off',
  ].join('\t');
  const list = [line, line, 'MISSING'].join('\n');
  const imported = bulkCards(list, es);
  expect(imported.rows).toEqual(bulkCards(list, en).rows);
  expect(imported.issues).toEqual([
    'Fila 2 · Identificador de tarjeta duplicado RACK-3',
    'La fila 3 debe incluir las primeras 11 columnas, incluso las celdas vacías.',
  ]);
  const card = imported.rows[0].card;
  expect(card).toMatchObject({
    area: 'Ready',
    source: 'Off',
    description: 'On',
    source_kind: 'buy',
  });
  expect(es(cardProblem({ ...card, second_bin: card.bin })!)).toBe(
    'Elija dos ubicaciones distintas para los contenedores.',
  );
  expect(es(supplierProblem({ email: 'invalid' })!)).toContain('CCO');
  const row = { card, refill: null };
  const without = catalogGroup(row, 'tag', es);
  const withTag = catalogGroup(
    { card: { ...card, design: { tags: ['Sin etiqueta'] } }, refill: null },
    'tag',
    es,
  );
  expect(without.title).toBe(withTag.title);
  expect(without.key).not.toBe(withTag.key);
  expect(catalogGroup(row, 'area', es).title).toBe('Ready');
  expect(catalogGroup(row, 'source', es).title).toBe('Off');
});
it('pairs displayed refill and label states with their stored codes in both languages', () => {
  const localized = (labels: typeof refillNames | typeof printNames) =>
    Object.fromEntries(Object.entries(labels).map(([key, label]) => [key, [en(label), es(label)]]));
  expect(localized(refillNames)).toEqual({
    requested: ['Requested', 'Solicitado'],
    reordered: ['Reordered', 'Pedido de nuevo'],
    refilled: ['Refilled', 'Repuesto'],
    cancelled: ['Cancelled', 'Canceladas'],
  });
  expect(localized(printNames)).toEqual({
    due: ['Print due', 'Impresión pendiente'],
    queued: ['In queue', 'En cola'],
    printed: ['Printed', 'Impreso'],
    placed: ['Placed', 'Colocado'],
  });
});
it('preserves reviewed supply values and withholds unverified mail errors in either language', () => {
  const notice: QuoteNotice = {
    label: 'PO {order} · line {line} · {quantity} {stock} open · {gap} {unit} short on this line.',
    values: {
      order: '0028 $& {line}',
      line: 2,
      quantity: '7.999999',
      stock: 'EA',
      gap: '0.000001',
      unit: 'EA',
    },
  };
  expect(quoteNoticeText(notice)).toBe(
    'PO 0028 $& {line} · line 2 · 7.999999 EA open · 0.000001 EA short on this line.',
  );
  expect(quoteNoticeText(notice, es)).toBe(
    'OC 0028 $& {line} · línea 2 · 7.999999 EA pendientes · faltan 0.000001 EA en esta línea.',
  );
  for (const t of [en, es])
    expect(reorderError(Error('private@example.invalid'), t)).not.toContain('@');
});
it('distinguishes built-in levels from saved skill and employee names', () => {
  const row: SkillCoverage = {
    version: '2',
    level: 2,
    assessed_on: '2026-10-01',
    expires_on: '2026-12-21',
    assessed_revision: '2',
    current_revision: '3',
    reverify_since: '3',
    gaps: ['below_target', 'expired', 'reverify'],
    target: {
      employee_id: 'E1',
      employee: 'Trainer',
      skill_id: 'INS',
      skill: 'Independent',
      level: 3,
      station: 'Inspection',
      shift: 'Day',
    },
  };
  const grid = renderToStaticMarkup(
    createElement(
      UiLanguageContext.Provider,
      { value: 'es' },
      createElement(SkillGrid, { rows: [row], open: () => {} }),
    ),
  );
  expect(grid).toContain('Competencias por empleado y puesto');
  expect(grid).toContain('Trainer');
  expect(grid).toContain('Independent');
  expect(grid).toContain('Por debajo del objetivo · Vencido · Volver a verificar');
  expect(skillReasons(row)).toEqual(['Below target', 'Expired', 'Re-verify']);
  const a = {
    cancelled: false,
    archived: false,
    total: 3,
    done: 1,
    locked: 1,
    waiting: 1,
    due_on: '2026-12-21',
  } as SkillsAssignment;
  expect(taskStatus(a, '2026-12-22', es)).toBe(
    'Fuera de plazo · Verificación del instructor · Necesita orientación',
  );
  expect(taskStatus(a, '2026-12-22')).toBe('Overdue · Trainer check · Needs coaching');
  const course = { ...blankCourse(), course_id: 'OP', title: 'Test', description: 'Example' };
  course.sections[0].title = 'Trainer {section} $&';
  expect(courseProblem(course, es)).toBe(
    'Añada un identificador de competencia, un nombre e instrucciones a cada elemento de Trainer {section} $&.',
  );
});
it('translates analytics on screen and keeps dates, counts and the workbook stable', () => {
  const data: SkillsMatrices = {
    contract: 'companion-v1',
    context: {
      actor_sid: 'S-1-5-21-1-2-3-1001',
      instance_id: '11111111-1111-4111-8111-111111111111',
    },
    items: [],
    targets: [],
    selected: null,
    choices: [],
    supervisors: [],
    people: [],
    today: '2026-12-25',
    checked_at: '2026-12-25T18:36:12Z',
    next_offset: null,
    analytics: {
      since: '2026-11-26',
      expires_through: '2027-01-24',
      active_people: 5,
      recent_people: 1,
      assessments: 12,
      recent_assessments: 6,
      course_completions: 1,
      active_targets: 7,
      planned: 3,
      past_plan: 1,
      expired: 1,
      expiring: 1,
    },
  };
  const book = analyticsWorkbook(data);
  const translated = analyticsRows(data, es);
  expect(translated[0][0]).toBe('Plan atrasado');
  expect(translated[0][2]).toContain(data.today);
  expect(translated.map((row) => row[1])).toEqual(analyticsRows(data).map((row) => row[1]));
  expect(analyticsWorkbook(data)).toEqual(book);
  expect(book.sheets[0].rows[0][0]).toBe('Past plan');
});
