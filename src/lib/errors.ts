import { ApiError } from '../api/client'

/**
 * Extracts a user-facing error message, preferring the first API field error.
 * Matches the behavior used by the model pool panel.
 */
export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    const firstField = error.fields
      ? Object.values(error.fields).find((value) => Boolean(value))
      : null
    return firstField || error.message || fallback
  }
  if (error instanceof Error) return error.message || fallback
  return fallback
}

/** Extracts non-empty API field errors into a plain map. */
export function errorFields(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError) || !error.fields) return {}
  const fields: Record<string, string> = {}
  for (const [key, value] of Object.entries(error.fields)) {
    if (typeof value === 'string' && value) fields[key] = value
  }
  return fields
}

/**
 * Extracts an error message without looking at API field errors.
 * Matches the behavior used by the GitHub pages and projects panel.
 */
export function simpleErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return error.message
  if (error instanceof Error && error.message) return error.message
  return fallback
}

/**
 * Extracts an Error message or falls back when the message is empty.
 * Matches the behavior used by the composer assist hook.
 */
export function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  return fallback
}
