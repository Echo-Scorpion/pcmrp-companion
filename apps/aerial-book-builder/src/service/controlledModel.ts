import Big from 'big.js';
import type {
  ControlledActor,
  ControlledAnswer,
  ControlledDefinition,
  ControlledDocumentApproval,
  ControlledEntry,
  ControlledField,
  ControlledFile,
  ControlledItem,
  ControlledLink,
  ControlledPublication,
  ControlledScope,
} from './generated/types.gen';
import type { WorkSelection } from './controlledClient';

export const scopeLabels = {
  part: 'Part number',
  job: 'Job',
  serial: 'Serial',
  operation: 'Operation',
  order_number: 'Sales order',
  model: 'Model',
  bom_revision: 'BOM revision',
  occurrence: 'BOM occurrence',
} satisfies Record<keyof ControlledScope, string>;
export const scopeLimits = {
  part: 256,
  job: 120,
  serial: 256,
  operation: 120,
  order_number: 256,
  model: 120,
  bom_revision: 256,
  occurrence: 500,
} satisfies Record<keyof ControlledScope, number>;
export const scopeKeys = Object.keys(scopeLabels) as (keyof ControlledScope)[];
export function cleanScope(scope: ControlledScope): ControlledScope {
  return Object.fromEntries(
    scopeKeys.flatMap((key) => (scope[key]?.trim() ? [[key, scope[key]!.trim()]] : [])),
  );
}
export function scopeText(scope: ControlledScope) {
  return scopeKeys
    .flatMap((key) => (scope[key] ? [scopeLabels[key] + ' ' + scope[key]] : []))
    .join(' · ');
}
export function scopeProblem(scope: ControlledScope, issue: boolean, forms: boolean) {
  for (const key of scopeKeys) {
    const value = scope[key];
    if (value && Array.from(value).length > scopeLimits[key])
      return scopeLabels[key] + ' must be at most ' + scopeLimits[key] + ' characters.';
  }
  if (scope.occurrence && (!scope.part || !scope.bom_revision || !scope.operation))
    return 'An occurrence needs a part number, BOM revision and operation.';
  if (issue && forms && (!scope.job || !scope.operation || !scope.serial))
    return 'Enter a job, serial and operation for this form.';
  if (issue && !scope.part && !scope.job && !scope.serial)
    return 'Pin to at least one part, job or serial.';
}

export function needsSourceVersion(source: ControlledDefinition['source'] | undefined) {
  return source === 'SharePoint' || source === 'Vault';
}

export function sameControlledFile(left: ControlledFile | null | undefined, right: ControlledFile) {
  return !!left && left.sha256 === right.sha256 &&
    left.byte_length === right.byte_length && left.media_type === right.media_type;
}

type OriginFields = 'source' | 'reference' | 'source_version';

export function unsafeDocumentText(value: string, multiline = false) {
  const unsafe =
    /\\|:\/\/|(?:^|\s)(?:file:|data:|javascript:|mailto:|https?:|(?:[a-z]:|\.\.?)?\/\S|www\.|bearer\s+)|(?:password|access_token|api_key|client_secret|authorization|sharedaccesssignature)\s*[=:]/i;
  return (
    unsafe.test(value) ||
    Array.from(value).some((c) => c.charCodeAt(0) < 32 && !(multiline && c === '\n'))
  );
}

export function sourceProblem(origin: Pick<ControlledDocumentApproval, OriginFields>) {
  const { source, reference, source_version } = origin;
  if (needsSourceVersion(source) && (!reference?.trim() || !source_version?.trim())) {
    return 'Enter both the ' + source + ' source reference and source version.';
  }
  for (const value of [reference, source_version]) {
    if (value && Array.from(value.trim()).length > 120)
      return 'Use up to 120 characters for each source reference and version.';
    if (value != null && (!value.trim() || unsafeDocumentText(value))) {
      return 'Use short internal identifiers without paths, links or credentials.';
    }
  }
}

export function sourceText({
  source,
  reference,
  source_version,
}: Pick<ControlledDefinition, OriginFields>) {
  const versioned = needsSourceVersion(source);
  return [
    source,
    reference ? 'Reference ' + reference : versioned && 'Reference not recorded',
    source_version
      ? 'Source version ' + source_version
      : versioned && 'Source version not recorded',
  ]
    .filter(Boolean)
    .join(' · ');
}

export const documentKinds = {
  drawing: 'Drawing',
  sop: 'SOP',
  checklist: 'Checklist',
  form: 'Form',
};
export const fieldKinds: Record<ControlledField['kind'], string> = {
  text: 'Text',
  measurement: 'Measurement',
  integer: 'Whole number',
  date: 'Date',
  choice: 'Choice',
  pass_fail: 'Pass or fail',
  signoff: 'Signoff',
};
export function workflow(item: ControlledItem) {
  if (!item.link || item.publication.kind !== 'form')
    return item.publication.document_type?.name ?? documentKinds[item.publication.kind];
  return stageName(item.link.stage);
}
function stageName(stage: ControlledLink['stage']) {
  return stage === 'complete'
    ? 'Completed'
    : stage === 'correct'
      ? 'Corrected'
      : stage === 'draft'
        ? 'Draft'
        : 'Issued';
}

// A current template can still have a historical response selected.
export function responseStatus(entry: ControlledEntry, link: ControlledLink) {
  const historical = entry.version !== link.version;
  return {
    historical,
    heading: stageName(entry.stage) + ' · Response ' + entry.version + ' of ' + link.version,
    notice: historical
      ? 'Historical evidence. Latest response ' +
        link.version +
        ' · ' +
        stageName(link.stage) +
        (link.exceptions.length ? ' · Exception' : '') +
        '.'
      : '',
  };
}

export function actorText(actor: ControlledActor) {
  return (actor.name?.split('\\').pop() || actor.sid) + ' · ' + new Date(actor.at).toLocaleString();
}

export function reference(publication: ControlledPublication) {
  return publication.code + ' · Rev ' + publication.label;
}

export function selectionFor(item: ControlledItem): WorkSelection {
  return item.link
    ? { link_id: item.link.link_id }
    : { code: item.publication.code, revision: item.publication.revision };
}

export function numeric(field: ControlledField) {
  return field.kind === 'measurement' || field.kind === 'integer';
}
export function limits(field: ControlledField) {
  if (field.minimum && field.maximum) return field.minimum + ' to ' + field.maximum;
  if (field.minimum) return 'At least ' + field.minimum;
  return field.maximum ? 'At most ' + field.maximum : '';
}
export function choices(field: ControlledField) {
  return field.kind === 'pass_fail' ? ['Pass', 'Fail'] : (field.choices ?? []);
}
export const numberPattern = (kind: ControlledField['kind']) =>
  kind === 'integer' ? '-?[0-9]{1,15}' : '-?[0-9]{1,15}(\\.[0-9]{1,8})?';
export function outside(field: ControlledField, value: string | boolean | undefined): boolean {
  if (field.kind === 'pass_fail') return value === 'Fail';
  if (
    !numeric(field) ||
    typeof value !== 'string' ||
    !value ||
    !new RegExp('^' + numberPattern(field.kind) + '$').test(value)
  )
    return false;
  const reading = new Big(value);
  return Boolean(
    (field.minimum && reading.lt(field.minimum)) || (field.maximum && reading.gt(field.maximum)),
  );
}

export function designProblem(fields: ControlledField[]) {
  if (!fields.length) return 'Add a field before approving the form.';
  if (fields.length > 60) return 'Use at most 60 fields per form.';
  const names = new Set<string>();
  const keys = new Set<string>();
  for (const [index, field] of fields.entries()) {
    const name = field.label.trim().toLowerCase();
    if (!name || names.has(name)) return `Give field ${index + 1} a distinct label.`;
    const key = field.key.toLowerCase();
    if (keys.has(key))
      return `Remove and reinsert field ${index + 1} to give it a distinct identity.`;
    names.add(name);
    keys.add(key);
    const descriptions = [
      field.label,
      field.hint,
      ...(numeric(field) ? [field.unit] : []),
      ...(field.kind === 'choice' ? choices(field) : []),
    ];
    if (descriptions.some((value) => value && unsafeDocumentText(value.trim())))
      return `Use plain text in field ${index + 1}. Remove paths, links, credentials and tabs.`;
    if ([field.label, field.hint].some((value) => value && Array.from(value.trim()).length > 120))
      return `Keep the label and hint for field ${index + 1} within 120 characters each.`;
    if (numeric(field) && field.unit && Array.from(field.unit.trim()).length > 30)
      return `Keep the unit for field ${index + 1} within 30 characters.`;
    if (field.kind === 'measurement' && !field.unit?.trim())
      return 'Enter a unit for ' + field.label + '.';
    if (field.kind === 'choice') {
      const options = choices(field).map((s) => s.trim().toLowerCase());
      if (
        options.length < 2 ||
        options.length > 20 ||
        new Set(options).size !== options.length ||
        options.some((option) => !option || Array.from(option).length > 120)
      )
        return 'Enter 2 to 20 distinct choices for ' + field.label + ', one per line.';
    }
    if (numeric(field)) {
      if (
        [field.minimum, field.maximum].some(
          (v) => v && !new RegExp('^' + numberPattern(field.kind) + '$').test(v),
        )
      )
        return 'Check the limits for ' + field.label + '.';
      if (field.minimum && field.maximum && new Big(field.minimum).gt(field.maximum))
        return 'Minimum exceeds maximum for ' + field.label + '.';
    }
  }
}

export function normalizeField(field: ControlledField): ControlledField {
  return {
    key: field.key,
    label: field.label.trim(),
    kind: field.kind,
    required: field.required,
    hint: field.hint?.trim() || null,
    ...(numeric(field) && {
      unit: field.unit?.trim() || null,
      minimum: field.minimum?.trim() || null,
      maximum: field.maximum?.trim() || null,
    }),
    ...(field.kind === 'choice' && { choices: choices(field).map((choice) => choice.trim()) }),
  };
}

export type Responses = Record<string, string | boolean>;
export function packAnswers(
  fields: ControlledField[],
  values: Responses,
  draft: boolean,
): ControlledAnswer[] {
  return fields.flatMap((field) => {
    const value = Object.hasOwn(values, field.key) ? values[field.key] : undefined;
    if (field.kind === 'signoff' && draft) return [];
    const answer = typeof value === 'string' ? value.trim() : value;
    return answer ? [{ key: field.key, value: answer }] : [];
  });
}
