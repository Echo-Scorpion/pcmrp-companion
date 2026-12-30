export const leanId = /^[A-Z0-9][A-Z0-9._-]{0,30}$/;
export const leanCode = (value: string) => value.trim().toUpperCase();
export const leanIdHint =
  'Use up to 31 letters, numbers, periods, underscores or hyphens. Start with a letter or number.';
export const leanLabel = (value: string | undefined | null, limit = 96) =>
  !!value?.trim() && value.trim().length <= limit && !/\p{Cc}/u.test(value.trim());
export function leanDateTime(value: string) {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
