// Development-only source inventory. Never imports application data or renders a page.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const areas = {
  navigation: [
    'WorkspaceNavigation',
    'WorkspaceSidebar',
    'WorkspaceQuickAccess',
    'WorkspaceTaskResults',
    'ServiceSettings',
    'interfaceLanguage/InterfaceLanguageFrame',
    'CompanyOptions',
    'EmployeeAccount',
    'SessionSummary',
    'accountProfile/AccountProfile',
    'accountProfile/InviteUsers',
    'accountProfile/SignInCheck',
    'MenuDefaultSettings',
    'LeanShared',
    'stationScan/index',
    'LeanRecovery',
    'ExcelExport',
    'ExcelReview',
    'ExcelRows',
    'ExcelSelectionPanel',
  ],
  procedures: [
    'Procedures',
    'ProcedureReview',
    'ProcedureEditor',
    'InstructionSourcePicker',
    'InstructionSourcePreview',
    'InstructionSources',
    'procedureAccess/index',
    'procedureAccess/GroupEditor',
    'procedureAccess/ApprovalRules',
    'procedureAccess/LinkPause',
    'procedureAccess/OwnerField',
    'procedureArchive/index',
    'procedureFinder/Filters',
    'procedureInsights/AuditDownload',
    'procedureAccess/Review',
    'procedureAccess/ShareDraft',
    'procedureFeedback/FeedbackSettings',
    'procedureFeedback/MyFeedback',
    'procedureLibrary/index',
    'procedureLibrary/DirectoryRows',
    'procedureLibrary/BatchReview',
    'procedureLibrary/BatchResults',
    'procedureLibrary/GroupResume',
    'procedureLibrary/HistoryLookup',
    'procedureLibrary/IndividualColours',
    'SopFinder',
    'SopRequests',
    'SopLinked',
    'SopObservations',
    'procedureFeedback/FeedbackOnly',
    'procedureFeedback/FeedbackCode',
    'procedureSites/SiteEditor',
    'procedureSites/SiteCopy',
    'procedureSites/CopyFields',
    'procedureSites/CopyTable',
    'procedureSites/GroupCopyPanel',
    'procedureSites/SiteTeam',
    'procedureAccess/RouteHint',
    'procedureLibrary/RevisionFields',
    'procedureLanguage/LanguagePicker',
    'procedureLanguage/ReviewedTranslations',
    'procedureLanguage/TranslationFields',
    'ProcedureUse',
    'procedureImpact/ReviewImpact',
    'procedureCopies/CopyRegister',
    'procedureApprovals/index',
    'procedureApprovals/Files',
    'procedureCopies/IssueCopy',
    'procedureInsights/index',
    'procedureInsights/ReportResults',
    'procedureComparison/index',
    'procedureComparison/ComparisonView',
    'SopOutput',
    'SopCover',
    'SopPaperSettings',
    'SopTranslationTools',
    'SopMedia',
    'SopColors',
    'sharedTags/RestrictedTags',
    'SopAuthorTools',
    'procedureAi/ModelAction',
    'procedureAi/OfflineWriting',
    'procedureAi/OptionalLanguages',
    'procedureAi/QuizSuggestions',
    'procedureAi/SaveTranslations',
    'procedureAi/TranslationReview',
    'procedureFormatting/FormattedField',
    'procedureImport/FileEditor',
    'procedureImport/Review',
    'procedureImport/index',
    'procedureLayouts/DraftCheck',
    'procedureLayouts/DraftDialog',
    'procedureLayouts/StepLayouts',
    'procedureLibrary/FolderLabel',
    'procedureManuals/CoverTools',
    'procedureManuals/DraftReview',
    'procedureManuals/ExportAll',
    'procedureManuals/ManualReader',
    'procedureManuals/ManualSet',
    'procedureManuals/SelectManuals',
    'procedureManuals/StaffManualLink',
    'procedureManuals/WordPreview',
    'procedureMediaStudio/CatalogPicture',
    'procedureMediaStudio/BrowserRecorder',
    'procedureMediaStudio/DictateInstruction',
    'procedureMediaStudio/Editor',
    'procedureMediaStudio/StagedEditor',
    'procedureMediaStudio/LocalPreview',
    'procedureMediaStudio/NarrationReview',
    'procedureMediaStudio/ShotReview',
    'procedureMediaStudio/SourcePicker',
    'procedureMediaStudio/StepsFromVideo',
    'procedureMediaStudio/StillSuggestions',
    'procedureMediaStudio/VideoTimeline',
    'procedureMediaStudio/AutomaticVideo',
    'procedureMediaStudio/VideoRedactions',
    'procedureMediaStudio/index',
    'procedurePaper/PrintReview',
    'procedurePaper/CompanyMark',
    'procedurePaper/PrintSettings',
    'procedurePaper/StationCards',
    'procedurePaper/QrFaces',
    'procedurePhone/PhoneCapture',
    'procedurePhone/StaffDraft',
    'procedureSites/SiteScope',
    'procedureWriting/WritingComparison',
    'procedureWriting/WritingDialog',
    'procedureWriting/index',
  ],
  skills: [
    'SkillGrid',
    'SkillsMatrix',
    'SkillsQr',
    'skillsMatrices/AddTeam',
    'skillsMatrices/AddProcedures',
    'skillsMatrices/MatrixLabel',
    'skillsSessions/RosterReview',
    'skillsSessions/SessionEditor',
    'skillsSessions/SessionEvidence',
    'skillsSessions/SessionPage',
    'skillsMatrices/ProcedureHeading',
    'skillsStation/PersonalLink',
    'SkillsPeople',
    'SkillsTeams',
    'SkillsTraining',
    'skillsProgress/ProgressGroups',
    'SkillsAssign',
    'SkillsCourses',
    'SkillsGroups',
    'SkillsQueue',
    'SkillsReport',
    'SkillsLesson',
    'SkillsObservation',
    'skillsMatrices/MatrixDashboard',
    'skillsMatrices/NamedMatrices',
    'skillsMatrices/TrainingItems',
    'SkillsQuestions',
    'SkillsSignature',
    'SkillsReplacement',
    'skillsMatrices/MatrixEditor',
    'skillsMatrices/MatrixScan',
    'skillsMatrices/CoverageGrid',
    'skillsMatrices/IndividualPlans',
    'skillsMatrices/TrainingAnalytics',
    'skillsBoard/StationDisplay',
    'skillsEvidence/FileControls',
    'skillsEvidence/Witnesses',
    'skillsStation/PassDesk',
    'skillsMatrices/LiveBoard',
    'skillsMaterials/ManagedOriginal',
    'skillsMaterials/ReviewTrainingItem',
  ],
  kanban: [
    'Kanban',
    'KanbanLibrary',
    'KanbanDetail',
    'KanbanAuthor',
    'KanbanReview',
    'KanbanSupply',
    'KanbanBulkEdit',
    'KanbanDesign',
    'KanbanBarcodeFields',
    'KanbanAppearanceFields',
    'kanbanMail/EmailTemplates',
    'KanbanPrint',
    'KanbanPlacement',
    'KanbanInquiry',
    'KanbanBatchReceipt',
    'KanbanBinStatus',
    'KanbanPhone',
    'kanbanMail/CompanyReorder',
    'KanbanCompare',
    'KanbanQuote',
    'kanbanMail/ReorderDraft',
    'kanbanPhoto/CardImages',
  ],
  tasks: [
    'tasks/TaskBoard',
    'tasks/TaskCards',
    'tasks/TaskAssignment',
    'tasks/TaskRun',
    'tasks/TaskView',
    'tasks/TaskHistory',
    'tasks/TaskAlerts',
    'tasks/TaskRecovery',
  ],
};

const service = fileURLToPath(new URL('../src/service/', import.meta.url));
const attributes = new Set([
  'title',
  'aria-label',
  'aria-description',
  'placeholder',
  'help',
  'label',
  'hint',
  'summary',
  'empty',
  'alt',
  'description',
  'message',
  'notice',
  'warning',
  'error',
]);
const errorAttributes = new Set(['warning', 'message', 'error']);
const issueCalls = new Set([
  'warn',
  'setError',
  'setProblem',
  'complain',
  'reject',
  'reportError',
  'setWarning',
  'fail',
  'alert',
  'setIssue',
  'setAlert',
]);
const noticeCalls = new Set([
  'tell',
  'setMessage',
  'setNotice',
  'notify',
  'report',
  'confirm',
  'notice',
]);
const getName = (node) => (node && ts.isIdentifier(node) ? node.text : undefined);
const literal = (node) =>
  node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node));
export function inspect(source, visit) {
  const seen = new Set();
  function entry(node, kind, value, localized = false, group = 'normal') {
    if (seen.has(node)) return;
    seen.add(node);
    const label = value.replace(/\s+/g, ' ').trim();
    if (/[A-Za-z]{2}/.test(label))
      visit({
        node,
        kind,
        label,
        localized,
        group,
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      });
  }
  function expression(node, group = 'normal', localized = false) {
    if (!node) return;
    if (ts.isParenthesizedExpression(node)) expression(node.expression, group, localized);
    if (literal(node)) entry(node, 'expression', node.text, localized, group);
    if (ts.isCallExpression(node) && getName(node.expression) === 't')
      expression(node.arguments[0], group, true);
    if (ts.isConditionalExpression(node)) {
      expression(node.whenTrue, group, localized);
      expression(node.whenFalse, group, localized);
    }
    if (
      ts.isBinaryExpression(node) &&
      [
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.QuestionQuestionToken,
      ].includes(node.operatorToken.kind)
    )
      expression(node.right, group, localized);
  }
  function walk(node) {
    if (ts.isJsxText(node)) entry(node, 'text', node.text);
    if (ts.isJsxAttribute(node) && attributes.has(node.name.getText(source))) {
      const value = node.initializer;
      const group = errorAttributes.has(node.name.getText(source)) ? 'error' : 'normal';
      if (value && ts.isStringLiteral(value)) entry(value, 'attribute', value.text, false, group);
      if (value && ts.isJsxExpression(value)) expression(value.expression, group);
    }
    if (ts.isJsxExpression(node) && !ts.isJsxAttribute(node.parent)) expression(node.expression);
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const name = getName(node.expression);
      const arg = node.arguments?.[0];
      if (name === 't') expression(arg, 'normal', true);
      if (name === 'UiFailure' || name === 'ScanProblem' || name === 'CaptureError')
        expression(arg, 'error', true);
      if (name === 'setStatus' && arg && !(literal(arg) && /^[a-z_-]+$/.test(arg.text)))
        expression(arg);
      if (name === 'Error' || name === 'LeanRejection' || issueCalls.has(name))
        expression(arg, 'error');
      if (noticeCalls.has(name)) expression(arg);
    }
    if (
      ts.isVariableDeclaration(node) &&
      ['problems', 'receiptLabels', 'kanbanReceiptLabels'].includes(getName(node.name)) &&
      /lean(Client|Commands)\.ts$/.test(source.fileName)
    ) {
      let initializer = node.initializer;
      if (initializer && ts.isAsExpression(initializer)) initializer = initializer.expression;
      if (initializer && ts.isObjectLiteralExpression(initializer))
        for (const p of initializer.properties) {
          if (ts.isPropertyAssignment(p))
            expression(p.initializer, node.name.text === 'problems' ? 'error' : 'normal', true);
        }
    }
    ts.forEachChild(node, walk);
  }
  walk(source);
  // A second pass separates dynamic phrases and possible helper copy from
  // directly visible controls. This is a review list, not a coverage claim.
  function review(node) {
    if (
      literal(node) &&
      !seen.has(node) &&
      /[A-Z][A-Za-z]+\s+[A-Za-z]{2}/.test(node.text) &&
      !ts.isImportDeclaration(node.parent) &&
      !ts.isPropertyAssignment(node.parent) &&
      !ts.isJsxAttribute(node.parent)
    )
      entry(node, 'candidate', node.text, false, 'review');
    if (ts.isTemplateExpression(node) && /[A-Za-z]{2}\s/.test(node.head.text))
      entry(node, 'candidate', node.getText(source), false, 'review');
    ts.forEachChild(node, review);
  }
  review(source);
}

// Independently review display expressions that can hide a label behind a code
// or helper. Record names, time stamps and messages supplied by the service can
// be intentional. This pass never evaluates an expression or infers a translation.
export function inspectComputed(source, visit) {
  const seen = new Set();
  const reported =
    /(?:Action|Heading|Hint|Label|Message|Notice|Outcome|Problem|Reason|State|Status|Warning)s?$/i;
  const lookup =
    /(?:Caption|Choice|Heading|Label|Message|Name|Option|Prompt|State|Status|Title|Warning)s?$/i;
  function add(node, kind) {
    if (seen.has(node)) return;
    seen.add(node);
    const label = node.getText(source).replace(/\s+/g, ' ').trim();
    visit({
      kind,
      line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      label: label.length > 170 ? label.slice(0, 169) + '…' : label,
    });
  }
  function display(node) {
    if (!node) return;
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isNonNullExpression(node)
    ) {
      display(node.expression);
    } else if (ts.isConditionalExpression(node)) {
      display(node.whenTrue);
      display(node.whenFalse);
    } else if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.PlusToken) {
        const phrase = (part) => literal(part) && /[A-Za-z]{2}/.test(part.text);
        if (phrase(node.left) || phrase(node.right)) add(node, 'joined');
        else {
          display(node.left);
          display(node.right);
        }
      } else if (op === ts.SyntaxKind.AmpersandAmpersandToken) display(node.right);
      else if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
        display(node.left);
        display(node.right);
      }
    } else if (ts.isTemplateExpression(node)) {
      if (
        [node.head, ...node.templateSpans.map((span) => span.literal)].some((part) =>
          /[A-Za-z]{2}/.test(part.text),
        )
      )
        add(node, 'template');
    } else if (ts.isElementAccessExpression(node)) {
      if (lookup.test(node.expression.getText(source))) add(node, 'lookup');
    } else if (ts.isPropertyAccessExpression(node) || ts.isIdentifier(node)) {
      if (reported.test(ts.isIdentifier(node) ? node.text : node.name.text)) add(node, 'value');
    } else if (ts.isCallExpression(node)) {
      const name = getName(node.expression);
      if (name && reported.test(name) && !node.arguments.some((arg) => getName(arg) === 't'))
        add(node, 'helper');
      else if (
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'join'
      )
        display(node.expression.expression);
    } else if (ts.isArrayLiteralExpression(node)) {
      for (const item of node.elements) display(item);
    }
  }
  function walk(node) {
    if (
      ts.isJsxExpression(node) &&
      (!ts.isJsxAttribute(node.parent) || attributes.has(node.parent.name.getText(source)))
    )
      display(node.expression);
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const name = getName(node.expression);
      if (
        name === 'Error' ||
        name === 'ExcelExportProblem' ||
        issueCalls.has(name) ||
        noticeCalls.has(name)
      )
        display(node.arguments?.[0]);
    }
    ts.forEachChild(node, walk);
  }
  walk(source);
}

export function loadSource(file) {
  const path = resolve(service, file.endsWith('.ts') ? file : file + '.tsx');
  return ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    path.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.TSX,
  );
}

export function screens(extended = false) {
  const selected = {
    ...areas,
    service: [
      'leanClient.ts',
      'leanCommands.ts',
      'leanHooks.ts',
      'stationScan/reader.ts',
      'stationScan/camera.ts',
    ],
  };
  if (!extended) return selected;
  const existing = new Set(Object.values(selected).flat());
  const extra = readdirSync(service, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) =>
      relative(service, resolve(entry.parentPath, entry.name))
        .split(sep)
        .join('/')
        .replace(/\.tsx$/, ''),
    )
    .filter(
      (file) =>
        /^(?:[Ii]nstruction|[Pp]rocedure|[Ss]op|[Ss]kill|[Ee]xcel|bomStructureExcel|SignaturePad|[Kk]anban|tasks\/|[Ll]ean|sharedTags\/|[Ww]orkspace|stationScan\/)/.test(
          file,
        ) &&
        !existing.has(file) &&
        !/\.test(?:\.|$)/.test(file),
    )
    .sort();
  return { ...selected, additional: extra };
}

export function inventory({
  extended = false,
  includeReview = false,
  includeComputed = false,
} = {}) {
  return Object.entries(screens(extended)).map(([area, files]) => {
    const remaining = [];
    let keyed = 0;
    let errors = 0;
    for (const file of files) {
      const source = loadSource(file);
      inspect(source, ({ label, line, localized, group }) => {
        if (group === 'review' && !includeReview) return;
        if (localized) {
          keyed++;
          if (group === 'error') errors++;
        } else remaining.push({ file, line, label, group });
      });
      if (includeComputed)
        inspectComputed(source, ({ label, line, kind }) =>
          remaining.push({ file, line, label: kind + ' · ' + label, group: 'computed' }),
        );
    }
    return { area, files: files.length, keyed, errors, remaining };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flag = (name) => process.argv.includes(name);
  for (const { area, files, keyed, errors, remaining } of inventory({
    extended: flag('--all'),
    includeReview: flag('--review'),
    includeComputed: flag('--computed'),
  })) {
    const count = (group) => remaining.filter((entry) => entry.group === group).length;
    console.log(
      area +
        ' · ' +
        files +
        ' files · normal ' +
        (keyed - errors) +
        ' keyed / ' +
        count('normal') +
        ' candidates · errors ' +
        errors +
        ' keyed / ' +
        count('error') +
        ' candidates' +
        (flag('--review') ? ' · review ' + count('review') : '') +
        (flag('--computed') ? ' · computed ' + count('computed') : ''),
    );
    if (flag('--list') || flag('--errors') || flag('--review') || flag('--computed'))
      for (const { file, line, label, group } of remaining) {
        if (!flag('--list') && !flag('--' + (group === 'error' ? 'errors' : group))) continue;
        console.log(
          '  ' +
            file +
            (file.endsWith('.ts') ? '' : '.tsx') +
            ':' +
            line +
            '  ' +
            group +
            '  ' +
            label,
        );
      }
  }
}
