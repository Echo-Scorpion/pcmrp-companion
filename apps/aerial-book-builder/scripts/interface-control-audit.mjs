// Source-only inventory for human review. No React bundle, browser, personal
// data, runtime string matching, translations or machine model are loaded.
import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { loadSource, screens } from './interface-language-audit.mjs';
import { collectLabels } from './interface-language-drafts.mjs';
import { registeredScopes } from './interface-catalog.mjs';
export { registeredScopes };

const src = fileURLToPath(new URL('../src/', import.meta.url));
const output = fileURLToPath(new URL('../../../tmp/languages61/', import.meta.url));
const controlTags = new Set([
  'button',
  'a',
  'option',
  'optgroup',
  'legend',
  'label',
  'summary',
  'input',
  'textarea',
  'select',
  'menu',
]);
const propNames =
  /^(?:aria-label|aria-description|title|hint|placeholder|label|caption|prompt|button|action|heading|linkText|legend|summary|toggle|text|confirmText|cancelText|[A-Za-z]+(?:Title|Label|Caption|ActionText|ButtonText))$/;
const custom =
  /(?:Action|Button|Field|Picker|Menu|Trigger|Toggle|Select|Search|Choice|Radio|Checkbox|Link|Tab|Heading|Filter|Switch|Control|Summary|Input)$/;
const roleName =
  /^(?:button|option|tab|link|checkbox|switch|radio|combobox|menuitem|menuitemcheckbox|menuitemradio)$/;
const fixed = new Set([
  'UTEM',
  'Companion',
  'MRP',
  'Vault',
  'PDF',
  'QR',
  'Ctrl K',
  'Esc',
  'Ctrl+K',
  'Ctrl+Shift+K',
  'UTC',
]);

// These audited source tables supply option labels indirectly via t(name),
// t(values[status]), translated search examples, or a shared field component.
// Never count the saved option IDs, imported content or printed instructions.
const choices = {
  'guides/handbook.ts': ['goals'],
  'workspaceTasks.ts': ['taskExamples'],
  'workspaceFinder.ts': ['recordLabel'],
  'workspaceShortcuts.ts': ['queueLabels'],
  'leanValues.ts': ['leanIdHint'],
  SessionSummary: ['states'],
  WorkspaceTaskResults: ['settingsLabels'],
  'procedureFinder/Filters': ['types', 'sorts'],
  'procedureCopies/CopyRegister': ['names'],
  'procedureImpact/impact.ts': ['areas'],
  'procedureLanguage/ReviewedTranslations': ['skipReasons'],
  'procedureInsights/report.ts': ['labels'],
  'procedureManuals/migration.ts': ['columns'],
  SopAuthorTools: ['suggestions'],
  'procedureMediaStudio/VideoRedactions': ['labels'],
  'procedureMediaStudio/Editor': ['names', 'tools'],
  'skillsSessions/RosterReview': ['labels'],
  'skillCoverage.ts': ['skillLevels', 'gapNames'],
  SkillsTraining: ['tabs', 'title'],
  SkillsLesson: ['decisions'],
  KanbanReview: ['decisions', 'actions'],
  KanbanInquiry: ['labels'],
  KanbanDesign: ['names'],
  'kanbanCards.ts': ['sourceNames', 'targetNames', 'printNames', 'refillNames', 'colors'],
  'kanbanPaper.ts': ['sizes', 'layouts'],
  'tasks/taskDisplay.ts': ['repeatNames', 'zones', 'views'],
  'tasks/TaskAlerts': ['labels', 'topics'],
  'tasks/TaskHistory': ['events'],
};
const valueTables = {
  'interfaceLanguage/translationPack.ts': 'translationPackLabels',
  'procedureMediaStudio/recorderLabels.ts': 'recorderLabels',
};
const supplemental = {
  navigation: [
    'workspacePages.ts',
    'companySystems.ts',
    'workspaceTasks.ts',
    'workspaceFinder.ts',
    'workspaceShortcuts.ts',
    'leanValues.ts',
    'ServiceApp',
    'BookSelectionPanel',
    'PurchaseOrders',
    'QuoteSplitAward',
    '../components/InventoryFilters',
    'guides/HelpLauncher',
    'guides/GuideBrowse',
    'guides/GuideLibrary',
    'guides/GuideShelves',
    'guides/PageHelp',
    'guides/GuideArticle',
    'guides/GuideVideo',
    'guides/LearningPath',
    'guides/recovery.ts',
    'guides/library.ts',
    'guides/handbook.ts',
  ],
  procedures: [
    'instructionPaper.ts',
    'procedureImpact/impact.ts',
    'procedureInsights/report.ts',
    'procedureManuals/migration.ts',
    'sopCoverWork.ts',
    ...Object.keys(valueTables),
  ],
  skills: ['skillCoverage.ts'],
  kanban: ['kanbanCards.ts', 'kanbanPaper.ts'],
  tasks: ['tasks/taskDisplay.ts'],
  kanbanPhone: ['../kanbanPhone/labels.ts'],
};
const string = (value) =>
  value && (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value));
const noWrap = (node) => {
  while (
    node &&
    (ts.isAsExpression(node) ||
      ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isSatisfiesExpression(node))
  )
    node = node.expression;
  return node;
};
const id = (node) => (node && ts.isIdentifier(node) ? node.text : null);
function typedKind(tag, attrs) {
  if (controlTags.has(tag)) return tag;
  if (custom.test(tag)) return 'custom';
  const role = attrs.properties.find((a) => ts.isJsxAttribute(a) && a.name.text === 'role');
  return role && string(role.initializer) && roleName.test(role.initializer.text)
    ? role.initializer.text
    : null;
}
export function controlRows(source, { scope, file, keys, pairs = {} }) {
  const rows = [],
    aliases = new Map(),
    refs = new Map(),
    seen = new Set();
  const add = (node, kind, type, key) => {
    if (seen.has(node)) return;
    if (key != null && (!key.trim() || !/[A-Za-z]{2}/.test(key))) return;
    seen.add(node);
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    rows.push({ scope, file, line, kind, type, ...(key ? { key } : {}) });
  };
  // Capture and phone authoring use short IDs in their local EN/ES pairs.
  // A function alias only applies if bound to the translation hook.
  function declarations(node) {
    if (ts.isVariableDeclaration(node) && id(node.name) && node.initializer) {
      const value = noWrap(node.initializer);
      const name = id(node.name);
      if (ts.isCallExpression(value)) {
        const hook = id(value.expression);
        if (hook === 'useLabel') aliases.set(name, 'capture');
        if (
          hook === 'useWords' &&
          (source.text.includes('procedureMobile') || scope === 'procedureMobile')
        )
          aliases.set(name, 'procedureMobile');
        if (hook === 'useUiText') aliases.set(name, 'desktop');
      }
      refs.set(name, refs.has(name) ? null : value);
    }
    ts.forEachChild(node, declarations);
  }
  declarations(source);
  function show(node, kind, translate = null, depth = 0) {
    node = noWrap(node);
    if (!node || depth > 8) return;
    const next = (n, t = translate) => show(n, kind, t, depth + 1);
    if (string(node) || ts.isJsxText(node)) {
      const label = ts.isJsxText(node) ? node.text.replace(/\s+/g, ' ').trim() : node.text;
      const key = pairs[translate]?.get(label) ?? label;
      if (fixed.has(key)) add(node, kind, 'fixed', key);
      else if (translate && (keys.has(key) || pairs[translate]?.has(label)))
        add(node, kind, 'key', key);
      else if (translate) add(node, kind, 'unknown', key);
      else add(node, kind, 'literal', key);
    } else if (ts.isJsxExpression(node)) next(node.expression);
    else if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      for (const child of node.children) next(child);
    } else if (ts.isConditionalExpression(node)) {
      next(node.whenTrue);
      next(node.whenFalse);
    } else if (ts.isBinaryExpression(node)) {
      if (
        [
          ts.SyntaxKind.PlusToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken,
        ].includes(node.operatorToken.kind)
      )
        next(node.left);
      next(node.right);
    } else if (ts.isCallExpression(node)) {
      const name = id(node.expression);
      if (aliases.has(name) || name === 't' || name === 'ui')
        next(node.arguments[0], aliases.get(name) ?? 'desktop');
      else if (name === 'labelFor') next(node.arguments[1], 'capture');
      else if (name === 'formatUi') next(node.arguments[0]);
      else if (
        translate &&
        ts.isPropertyAccessExpression(node.expression) &&
        ['toLowerCase', 'toUpperCase'].includes(node.expression.name.text)
      )
        next(node.expression.expression);
      else add(node, kind, translate ? 'computed' : 'dynamic');
    } else if (
      ts.isIdentifier(node) ||
      ts.isElementAccessExpression(node) ||
      ts.isPropertyAccessExpression(node) ||
      ts.isTemplateExpression(node)
    ) {
      const ref = refs.get(id(node));
      if (
        ref &&
        ((ts.isCallExpression(ref) &&
          ['ui', 't', ...aliases.keys()].includes(id(ref.expression))) ||
          (translate && string(ref)))
      )
        next(ref);
      else add(node, kind, translate ? 'computed' : 'dynamic');
    }
  }
  function visit(node) {
    // An empty state or an instruction next to a control can carry the
    // recovery action. Include owned messages, never parts or field values.
    if (
      scope === 'navigation' &&
      ts.isCallExpression(node) &&
      aliases.get(id(node.expression)) === 'desktop' &&
      string(node.arguments[0])
    )
      show(node.arguments[0], 'instruction', 'desktop');
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const name = id(node.name);
      const catalog = choices[file]?.includes(name);
      const dictionary = valueTables[file] === name;
      const tool = file === 'procedureMediaStudio/Editor' && name === 'tools';
      const colours = file === 'instructionPaper.ts' && name === 'printColours';
      const cover = file === 'sopCoverWork.ts' && name === 'coverPresets';
      const phone = scope === 'kanbanPhone' && file.endsWith('labels.ts') && name === 'controls';
      function collect(value) {
        if (ts.isConditionalExpression(value)) {
          collect(value.whenTrue);
          collect(value.whenFalse);
          return;
        }
        if (ts.isPropertyAssignment(value)) {
          if (dictionary || tool || colours || phone) {
            const english = value.name.text;
            if (
              english &&
              (!phone || (!english.includes('.') && english.length <= 32)) &&
              keys.has(english)
            )
              add(value.name, 'choice', 'key', english);
            if (!tool) return;
          }
          if (cover && !['heading', 'hint'].includes(value.name.text)) return;
          collect(value.initializer);
          return;
        }
        if (string(value) && keys.has(value.text)) show(value, 'choice', 'desktop');
        else ts.forEachChild(value, collect);
      }
      if (catalog || dictionary || colours || cover || phone) collect(node.initializer);
    }
    if (
      ts.isCallExpression(node) &&
      id(node.expression) === 't' &&
      ts.isPropertyAccessExpression(node.arguments[0]) &&
      node.arguments[0].name.text === 'status'
    ) {
      const states =
        file === 'SopRequests'
          ? ['requested', 'assigned', 'completed', 'declined']
          : ['Procedures', 'ProcedureReview', 'SopFinder', 'procedureImpact/ReviewImpact'].includes(
                file,
              )
            ? ['draft', 'reviewing', 'returned', 'approved']
            : [];
      for (const key of states)
        if (keys.has(key)) {
          const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          rows.push({ scope, file, line, kind: 'record status', type: 'key', key });
        }
    }
    if (file === 'workspaceTasks.ts' && ts.isCallExpression(node) && id(node.expression) === 'page')
      show(node.arguments[1], 'task hint', 'desktop');
    if (file === 'tasks/taskDisplay.ts' && ts.isReturnStatement(node)) {
      const owner = ts.findAncestor(node, ts.isFunctionDeclaration);
      if (['stateLabel', 'taskAction'].includes(id(owner?.name)))
        show(node.expression, 'task action', 'desktop');
    }
    if (
      ts.isArrayLiteralExpression(node) &&
      ts.isArrayLiteralExpression(node.parent) &&
      ts.findAncestor(node, (n) => ts.isPropertyAccessExpression(n) && n.name.text === 'map')
    ) {
      for (const value of node.elements.slice(1))
        if (string(value) && keys.has(value.text)) show(value, 'choice', 'desktop');
    }
    if (
      ts.isObjectLiteralExpression(node) &&
      ts.findAncestor(
        node,
        (n) =>
          ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          id(n.expression.expression) === 'Object' &&
          n.expression.name.text === 'entries',
      )
    ) {
      for (const field of node.properties)
        if (
          ts.isPropertyAssignment(field) &&
          string(field.initializer) &&
          keys.has(field.initializer.text)
        )
          show(field.initializer, 'choice', 'desktop');
    }
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const tag = opening.tagName.getText(source);
      const kind = typedKind(tag, opening.attributes);
      for (const attr of opening.attributes.properties) {
        if (!ts.isJsxAttribute(attr)) continue;
        const prop = attr.name.getText(source);
        if (propNames.test(prop)) show(attr.initializer, prop);
        if (tag === 'Swatch' && prop === 'name') show(attr.initializer, 'color');
        if (
          tag === 'LeanPhotoInput' &&
          prop === 'labels' &&
          attr.initializer &&
          ts.isJsxExpression(attr.initializer)
        ) {
          const labels = noWrap(attr.initializer.expression);
          if (labels && ts.isObjectLiteralExpression(labels)) {
            for (const field of labels.properties) {
              if (
                ts.isPropertyAssignment(field) &&
                ['checkPhoto', 'caption', 'remove'].includes(field.name.text)
              ) {
                show(field.initializer, 'photo');
              }
            }
          } else if (labels) show(labels, 'photo');
        }
        if (scope === 'kanbanPhone' && tag === 'Text' && prop === 'name')
          show(attr.initializer, 'field', 'desktop');
      }
      if (kind && ts.isJsxElement(node)) for (const child of node.children) show(child, kind);
    }
    // Navigation pages are selected from explicit source tables.
    // Only the path name and button caption are interface text. Never
    // pick up course IDs, search queries or recorded lesson content.
    if (
      file === 'guides/library.ts' &&
      ts.isCallExpression(node) &&
      id(node.expression) === 'taskPath'
    )
      show(node.arguments[0], 'tutorial path', 'desktop');
    if (
      file === 'guides/library.ts' &&
      ts.isPropertyAssignment(node) &&
      node.name.text === 'title'
    ) {
      const owner = ts.findAncestor(node, ts.isVariableDeclaration);
      if (id(owner?.name) === 'paths') show(node.initializer, 'tutorial path', 'desktop');
    }
    if (
      file === 'guides/recovery.ts' &&
      ts.isPropertyAssignment(node) &&
      node.name.text === 'button'
    )
      show(node.initializer, 'recovery shortcut', 'desktop');
    if (scope === 'navigation' && ts.isPropertyAssignment(node)) {
      const field = node.name.text;
      const value = noWrap(node.initializer);
      if (field === 'label' && string(value)) show(value, 'menu', 'desktop');
      const owner = ts.findAncestor(node, ts.isVariableDeclaration);
      if (
        file === 'workspacePages.ts' &&
        owner &&
        ['partDestinationLabels', 'workflowLabels'].includes(id(owner.name)) &&
        string(value)
      )
        show(value, 'menu', 'desktop');
      if (file === 'companySystems.ts' && ts.isArrayLiteralExpression(value))
        show(value.elements[0], 'menu', 'desktop');
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return rows;
}

export function controlSummary(rows, dictionaries) {
  const catalog = new Map(),
    byScope = new Map(),
    unresolved = [];
  for (const { type, key, ...place } of rows) {
    if (type !== 'key') {
      unresolved.push({ ...place, type, ...(key ? { key } : {}) });
      continue;
    }
    if (!catalog.has(key)) catalog.set(key, []);
    catalog.get(key).push(place);
    if (!byScope.has(place.scope)) byScope.set(place.scope, new Set());
    byScope.get(place.scope).add(key);
  }
  const codes = Object.keys(dictionaries);
  const missing = [...catalog]
    .map(([key, locations]) => ({
      key,
      locations,
      languages: codes.filter((code) => !dictionaries[code].has(key)),
    }))
    .filter((entry) => entry.languages.length)
    .sort(
      (a, b) =>
        new Set(b.locations.map((row) => row.file)).size -
          new Set(a.locations.map((row) => row.file)).size ||
        b.locations.length - a.locations.length ||
        a.key.localeCompare(b.key, 'en'),
    );
  const absent = new Set(missing.map((entry) => entry.key));
  return {
    catalog: catalog.size,
    occurrences: rows.length - unresolved.length,
    complete: catalog.size - missing.length,
    scopes: Object.fromEntries(
      [...byScope].map(([area, keys]) => [
        area,
        { known: keys.size, missing: [...keys].filter((key) => absent.has(key)).length },
      ]),
    ),
    exceptions: Object.fromEntries(
      ['fixed', 'literal', 'unknown', 'computed', 'dynamic'].map((type) => [
        type,
        unresolved.filter((r) => r.type === type).length,
      ]),
    ),
    missing,
    unresolved,
  };
}
function pairsIn(path) {
  const source = loadSource('../' + path + '/labels.ts');
  const pairs = new Map();
  for (const node of source.statements) {
    if (!ts.isVariableStatement(node)) continue;
    for (const declaration of node.declarationList.declarations) {
      const object = noWrap(declaration.initializer);
      if (!object || !ts.isObjectLiteralExpression(object)) continue;
      for (const p of object.properties) {
        if (
          ts.isPropertyAssignment(p) &&
          ts.isArrayLiteralExpression(p.initializer) &&
          string(p.initializer.elements[0])
        )
          pairs.set(p.name.text, p.initializer.elements[0].text);
      }
    }
  }
  return pairs;
}
function phoneFiles(scope) {
  const root = resolve(src, scope);
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.tsx') && !e.name.endsWith('.test.tsx'))
    .map(
      (entry) =>
        '../' +
        relative(src, resolve(entry.parentPath, entry.name)).split(sep).join('/').slice(0, -4),
    );
}
export function controlInventory() {
  const keys = new Set(collectLabels().map((row) => row.key));
  const pairs = { capture: pairsIn('capture'), procedureMobile: pairsIn('procedureMobile') };
  const files = screens();
  // screens() contains shared arrays, so only create new local lists.
  for (const scope of [
    'posted',
    'handheld',
    'station',
    'capture',
    'procedureMobile',
    'kanbanPhone',
  ])
    files[scope] = phoneFiles(scope);
  for (const [scope, paths] of Object.entries(supplemental))
    files[scope] = [...files[scope], ...paths];
  const rows = [];
  for (const [scope, paths] of Object.entries(files))
    for (const file of paths) {
      const source = loadSource(file);
      if (source.parseDiagnostics.length) throw Error('Check syntax of ' + file);
      rows.push(...controlRows(source, { file, scope, keys, pairs }));
    }
  return rows;
}
export function dictionaryKeys(scopes = registeredScopes()) {
  const primary = resolve(src, 'localization', 'primary');
  return Object.fromEntries(
    readdirSync(primary)
      .filter((name) => name.endsWith('.json'))
      .map((name) => {
        const locales = scopes.map((level) => resolve(src, 'localization', level, name));
        const keys = locales.flatMap((path) => Object.keys(JSON.parse(readFileSync(path, 'utf8'))));
        return [name.slice(0, -5), new Set(keys)];
      }),
  );
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = controlSummary(controlInventory(), dictionaryKeys());
  mkdirSync(output, { recursive: true });
  writeFileSync(resolve(output, 'control-review.json'), JSON.stringify(report, null, 2));
  const { catalog, occurrences, complete, scopes, exceptions } = report;
  console.log({ catalog, occurrences, complete, scopes, exceptions });
  if (report.missing.length) {
    for (const { key, languages } of report.missing)
      console.error('Missing control ' + JSON.stringify(key) + ' in ' + languages.join(', '));
    process.exitCode = 1;
  }
}
