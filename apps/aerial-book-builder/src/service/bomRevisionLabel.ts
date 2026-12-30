export function revisionName(label?: string | null): string {
  if (!label) return 'Preliminary';
  return label.includes('.') ? 'Preliminary ' + label : 'Revision ' + label;
}
