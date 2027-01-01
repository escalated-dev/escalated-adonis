import type { HttpContext } from '@adonisjs/core/http'

/**
 * Flashes a form's field errors for the next page: in `inputErrorsBag`, which the Inertia
 * adapter reads into the page's `errors`, and as `errors` for a host that shares that.
 */
export function flashFormErrors(
  session: HttpContext['session'],
  errors: Record<string, string | string[]>
): void {
  session.flash('errors', errors)
  session.flash(
    'inputErrorsBag',
    Object.fromEntries(
      Object.entries(errors).map(([field, error]) => [
        field,
        Array.isArray(error) ? error : [error],
      ])
    )
  )
}
