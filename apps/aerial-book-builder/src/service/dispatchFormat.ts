import type { DispatchSource } from './generated/types.gen';

export function when(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
}
export function duration(seconds: number) {
  return [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}
export function statusText(value: string) {
  return value[0].toUpperCase() + value.slice(1).replaceAll('_', ' ');
}
export function reference(source: DispatchSource) {
  const demand = source.demand;
  return [
    demand.sales_order ? 'Sales order ' + demand.sales_order : demand.reference,
    demand.serial ? 'Serial ' + demand.serial : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
export const validQuantity = (value: string) => /^(0|[1-9][0-9]{0,11})(\.[0-9]{1,6})?$/.test(value);
export const positive = (value: string) => validQuantity(value) && /[1-9]/.test(value);
/** Compare quantities exactly after checking the six-place service format. */
export function millionths(value: string) {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(6, '0'));
}
export function toggle<T>(items: T[], item: T) {
  return items.includes(item) ? items.filter((v) => v !== item) : [...items, item];
}
