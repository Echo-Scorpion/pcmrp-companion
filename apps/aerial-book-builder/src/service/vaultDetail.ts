export type VaultSubject = {
  kind: 'file' | 'item';
  id: string;
  master: string;
  name: string;
  version: number;
  revision?: string;
  state?: string;
  title?: string;
  description?: string;
  category?: string;
  unit?: string;
  author?: string;
  modified?: string;
};
export type VaultItem = VaultSubject & { kind: 'item' };

export type VaultProperty = {
  id: string;
  name: string;
  type: 'text' | 'number' | 'date' | 'yes_no' | 'image' | 'other';
  system: boolean;
} & (
  | { status: 'value' | 'truncated'; value: string }
  | { status: 'empty' | 'unsupported'; value?: never }
);

export type VaultLink = {
  position?: string;
  quantity?: string;
  unit?: string;
  reference?: string;
  properties?: VaultProperty[];
} & (
  | { subject: VaultSubject; componentName?: never; relation: string; included?: boolean }
  | {
      subject?: never;
      componentName: string;
      relation: 'Unassigned component';
      included: false;
      quantity: string;
    }
);

export type VaultSection = 'properties' | 'uses' | 'parents' | 'items' | 'files' | 'versions';
export type VaultBomView = 'current' | 'saved';
export const isBomSection = (section: VaultSection) => section === 'uses' || section === 'parents';
export type VaultLocation = Pick<VaultSubject, 'kind' | 'id' | 'master' | 'version'> & {
  section: VaultSection;
  view?: VaultBomView;
};
export type VaultDetail = {
  subject: VaultSubject;
  section: VaultSection;
  coverage: 'complete' | 'partial' | 'withheld' | 'unavailable';
  properties: VaultProperty[];
  links: VaultLink[];
  assignedOnly?: true;
  view?: VaultBomView | 'earlier';
  more?: string;
};

// File history still uses the original master-based "versions" command.
export const sections: Record<VaultSubject['kind'], readonly VaultSection[]> = {
  file: ['versions', 'properties', 'uses', 'parents', 'items'],
  item: ['properties', 'uses', 'parents', 'files', 'versions'],
};

export const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
export const nonempty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
export const key = (v: unknown): v is string =>
  nonempty(v) && /^[1-9][0-9]{0,18}$/.test(v) && (v.length < 19 || v <= '9223372036854775807');
export const token = (v: unknown): v is string => nonempty(v) && /^[a-f0-9]{32}$/.test(v);
const only = (row: Record<string, unknown>, fields: readonly string[]) =>
  Object.keys(row).every((field) => fields.includes(field));
const optionalText = (row: Record<string, unknown>, fields: readonly string[]) =>
  fields.every((field) => row[field] === undefined || typeof row[field] === 'string');

const subjectText = ['revision', 'state', 'title', 'description', 'category', 'unit', 'author'];
const subjectFields = ['kind', 'id', 'master', 'name', 'version', 'modified', ...subjectText];
function subject(v: unknown): v is VaultSubject {
  return (
    record(v) &&
    only(v, subjectFields) &&
    (v.kind === 'file' || v.kind === 'item') &&
    key(v.id) &&
    key(v.master) &&
    nonempty(v.name) &&
    typeof v.version === 'number' &&
    Number.isSafeInteger(v.version) &&
    v.version > 0 &&
    optionalText(v, subjectText) &&
    (v.modified === undefined ||
      (nonempty(v.modified) &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?$/.test(v.modified) &&
        Number.isFinite(Date.parse(v.modified))))
  );
}

const fitsReply = (reply: unknown) =>
  new TextEncoder().encode(JSON.stringify(reply)).length <= 2 * 1024 * 1024;

export function itemPage(
  reply: unknown,
  session: string,
): reply is { items: VaultItem[]; more?: string } {
  return (
    record(reply) &&
    only(reply, ['status', 'session', 'items', 'more']) &&
    reply.status === 'ready' &&
    token(reply.session) &&
    reply.session === session &&
    (reply.more === undefined || token(reply.more)) &&
    Array.isArray(reply.items) &&
    reply.items.every((row) => subject(row) && row.kind === 'item') &&
    fitsReply(reply)
  );
}

const propertyFields = ['id', 'name', 'type', 'system', 'status', 'value'];
const propertyTypes = ['text', 'number', 'date', 'yes_no', 'image', 'other'];
function property(v: unknown): v is VaultProperty {
  return (
    record(v) &&
    only(v, propertyFields) &&
    key(v.id) &&
    nonempty(v.name) &&
    typeof v.type === 'string' &&
    propertyTypes.includes(v.type) &&
    typeof v.system === 'boolean' &&
    (v.status === 'value' || v.status === 'truncated'
      ? typeof v.value === 'string'
      : (v.status === 'empty' || v.status === 'unsupported') && v.value === undefined)
  );
}

const linkText = ['position', 'quantity', 'unit', 'reference'];
const linkFields = ['subject', 'componentName', 'relation', 'included', 'properties', ...linkText];
function link(v: unknown, target: VaultLocation, componentRows: boolean): v is VaultLink {
  if (
    !record(v) ||
    !only(v, linkFields) ||
    !nonempty(v.relation) ||
    !optionalText(v, linkText) ||
    (v.included !== undefined && typeof v.included !== 'boolean') ||
    (v.properties !== undefined && (!Array.isArray(v.properties) || !v.properties.every(property)))
  )
    return false;
  if (v.relation === 'Unassigned component') {
    return (
      componentRows &&
      target.kind === 'item' &&
      target.section === 'uses' &&
      !('subject' in v) &&
      nonempty(v.componentName) &&
      nonempty(v.quantity) &&
      v.included === false
    );
  }
  const kind =
    target.section === 'files' ? 'file' : target.section === 'items' ? 'item' : target.kind;
  return (
    !('componentName' in v) &&
    subject(v.subject) &&
    v.subject.kind === kind &&
    (target.section !== 'versions' || v.subject.master === target.master)
  );
}

export function parseVaultDetail(
  reply: unknown,
  session: string,
  target: VaultLocation,
  componentRows = false,
): VaultDetail | undefined {
  if (
    !record(reply) ||
    !only(reply, ['status', 'session', 'detail']) ||
    reply.status !== 'ready' ||
    !token(reply.session) ||
    reply.session !== session ||
    !sections[target.kind].includes(target.section) ||
    (target.kind === 'file' && target.section === 'versions')
  ) {
    return;
  }
  const page = reply.detail;
  if (
    !record(page) ||
    !only(page, ['subject', 'section', 'coverage', 'properties', 'links', 'view', 'more']) ||
    !subject(page.subject) ||
    page.subject.kind !== target.kind ||
    page.subject.id !== target.id ||
    page.subject.master !== target.master ||
    page.subject.version !== target.version ||
    page.section !== target.section ||
    (page.more !== undefined && !token(page.more)) ||
    !Array.isArray(page.properties) ||
    !Array.isArray(page.links) ||
    page.properties.length + page.links.length > 100 ||
    (page.section === 'properties' ? page.links.length > 0 : page.properties.length > 0) ||
    !page.properties.every(property) ||
    !page.links.every((row) => link(row, target, componentRows))
  ) {
    return;
  }
  if (page.coverage === 'withheld' || page.coverage === 'unavailable') {
    if (page.more !== undefined || page.properties.length || page.links.length) return;
  } else if (page.coverage !== 'partial' && page.coverage !== 'complete') {
    return;
  }
  const view = page.view;
  if (view !== undefined && view !== 'current' && view !== 'saved' && view !== 'earlier') return;
  if (target.view !== undefined) {
    if (
      !componentRows ||
      target.kind !== 'item' ||
      !isBomSection(target.section) ||
      (view !== target.view &&
        !(view === 'earlier' && target.view === 'current') &&
        !(view === undefined && (page.coverage === 'unavailable' || page.coverage === 'withheld')))
    )
      return;
  } else if (view !== undefined) return;
  if (!fitsReply(reply)) return;
  return {
    subject: page.subject,
    section: target.section,
    coverage: page.coverage,
    properties: page.properties,
    links: page.links,
    ...(view !== undefined ? { view } : {}),
    ...(!componentRows && target.kind === 'item' && target.section === 'uses'
      ? { assignedOnly: true as const }
      : {}),
    more: page.more,
  };
}

export function appendVaultDetail(previous: VaultDetail, page: VaultDetail): VaultDetail {
  // A denial or failed read supersedes everything previously shown for this section.
  if (page.coverage === 'withheld' || page.coverage === 'unavailable') return page;
  return {
    ...page,
    coverage: previous.coverage === 'partial' ? 'partial' : page.coverage,
    properties: [...previous.properties, ...page.properties],
    // The same component can occupy several positions, including excluded rows.
    links: [...previous.links, ...page.links],
  };
}

export const stamp = (v?: string) => {
  if (!v || !Number.isFinite(Date.parse(v))) return '—';
  return new Date(v).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};

export function propertyLabel(row: VaultProperty) {
  const labels = {
    text: 'Text',
    number: 'Number',
    date: 'Date',
    yes_no: 'Yes/no',
    image: 'Image',
    other: 'Other',
  };
  return (row.system ? 'System' : 'User') + ' · ' + labels[row.type];
}

export const propertyStatus = {
  value: '',
  empty: 'Empty',
  unsupported: 'Unsupported format',
  truncated: 'Truncated',
};

export function matchesProperty(row: VaultProperty, term: string) {
  return [row.name, row.value, propertyLabel(row), propertyStatus[row.status]].some((field) =>
    field?.toLowerCase().includes(term),
  );
}

// Filter the same labels the employee sees, including zero quantities.
export function placementLabels(row: VaultLink) {
  return {
    position: row.position !== undefined ? 'Position ' + row.position : undefined,
    quantity:
      row.quantity !== undefined
        ? 'Qty ' + [row.quantity, row.unit].join(' ').trim()
        : row.unit
          ? 'Unit ' + row.unit
          : undefined,
    inclusion: row.included === undefined ? undefined : row.included ? 'Included' : 'Excluded',
    reference: row.reference ? 'Reference ' + row.reference : undefined,
  };
}

export function relationshipLabel(row: VaultLink) {
  const { subject } = row;
  if (!subject) return 'No Vault Item assigned';
  return [
    row.relation,
    'Revision ' + (subject.revision || '—'),
    'Version ' + subject.version,
    subject.state?.trim() || 'Unknown lifecycle',
  ].join(' · ');
}

export function matchesLink(row: VaultLink, term: string) {
  const { subject } = row;
  return (
    [
      subject?.name ?? row.componentName,
      subject?.title,
      subject?.kind === 'file' && subject.description
        ? 'Check-in comment · ' + subject.description
        : subject?.description,
      !subject ? row.relation : undefined,
      relationshipLabel(row),
      ...Object.values(placementLabels(row)),
    ].some((field) => field?.toLowerCase().includes(term)) ||
    (row.properties?.some((property) => matchesProperty(property, term)) ?? false)
  );
}
