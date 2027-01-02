import { getConfig } from '../helpers/config.js'

/*
|--------------------------------------------------------------------------
| Request fields
|--------------------------------------------------------------------------
|
| A JSON body can hold a number, a list or an object where a form has text.
| These keep such a value from reaching the database.
|
*/

/** `value` when it is text with something in it, otherwise null. */
export function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/** `value` when it is one of the priorities the ticket forms offer, otherwise null. */
export function offeredPriority(value: unknown): string | null {
  const configured: readonly string[] | undefined = getConfig().priorities
  const offered = configured?.length ? configured : ['low', 'medium', 'high', 'urgent', 'critical']
  return typeof value === 'string' && offered.includes(value) ? value : null
}

/** A posted rating as a whole number from 1 to 5, or null. */
export function ratingValue(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const rating = Number(value)
  return Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : null
}

/** What a `text` column holds on MySQL and MariaDB, in bytes. Other limits are in characters. */
export const MAX_TEXT = 65535

/**
 * Whether the text exceeds a column: `MAX_TEXT` in bytes, a smaller limit in characters,
 * where an emoji counts as one.
 */
export function longerThan(text: string, max: number): boolean {
  return (max === MAX_TEXT ? Buffer.byteLength(text) : [...text].length) > max
}

/** The limit as an error message names it. */
export function lengthLimit(max: number): string {
  return `${max} ${max === MAX_TEXT ? 'bytes' : 'characters'}`
}

/** What is wrong with a required text field, or null. */
export function requiredTextError(value: unknown, field: string, max = MAX_TEXT): string | null {
  const text = textOrNull(value)
  if (text === null) return `The ${field} field is required.`
  if (longerThan(text, max)) {
    return `The ${field} may not be longer than ${lengthLimit(max)}.`
  }
  return null
}
