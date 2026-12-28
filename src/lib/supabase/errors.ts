import { isAuthRetryableFetchError, isAuthSessionMissingError } from '@supabase/supabase-js'

// What went wrong, in terms the screens act on. Rules: docs/architecture.md
export type AppErrorKind =
  | 'network' // request never reached the server, or the server is down: retrying may help
  | 'server' // the server answered with an error: retrying won't help
  | 'invalid-credentials'
  | 'rate-limit'
  | 'forbidden' // Postgres 42501 or HTTP 401/403: no grant, RLS refused, or the token is missing or expired
  | 'not-found' // PostgREST PGRST116: .single() found no row; Auth user_banned: the player is removed from the game
  | 'unknown'

export class AppError extends Error {
  readonly kind: AppErrorKind

  constructor(kind: AppErrorKind, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'AppError'
    this.kind = kind
  }
}

// `status` is for PostgREST: its error object has no status, the response does
export function toAppError(error: unknown, status?: number): AppError {
  if (error instanceof AppError) return error

  const fields = typeof error === 'object' && error !== null ? (error as { code?: unknown; status?: unknown }) : {}
  const code = typeof fields.code === 'string' ? fields.code : undefined
  const httpStatus = typeof fields.status === 'number' ? fields.status : status
  const message = error instanceof Error ? error.message : String(error)
  const make = (kind: AppErrorKind) => new AppError(kind, message, { cause: error })

  if (isAuthRetryableFetchError(error)) return make('network')
  if (code === 'invalid_credentials') return make('invalid-credentials')
  if (httpStatus === 429) return make('rate-limit')
  if (code === '42501' || httpStatus === 401 || httpStatus === 403) return make('forbidden')
  if (code === 'PGRST116' || code === 'user_banned') return make('not-found')
  if (httpStatus === 0 || (httpStatus !== undefined && httpStatus >= 500)) return make('network')
  if (httpStatus !== undefined && httpStatus >= 400) return make('server')
  return make('unknown')
}

const SESSION_OVER_CODES = new Set([
  'bad_jwt',
  'refresh_token_already_used',
  'refresh_token_not_found',
  'session_expired',
  'session_not_found',
  'user_banned',
  'user_not_found',
])

// Auth itself says that the session has ended. A bare 401 or 403 may come from something between the site and the
// server, and a 429 says nothing about the session
export function isSessionOver(error: unknown): boolean {
  if (isAuthSessionMissingError(error)) return true
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined
  return typeof code === 'string' && SESSION_OVER_CODES.has(code)
}

// Postgres 23503: the record that the row belongs to has been deleted
export function isRecordGone(error: unknown): boolean {
  const cause = error instanceof AppError ? error.cause : error
  return typeof cause === 'object' && cause !== null && (cause as { code?: unknown }).code === '23503'
}

// The server answered that it did not write. Without an answer the write may have happened: do not undo its other half.
export function isWriteRefused(error: unknown): boolean {
  return error instanceof AppError && error.kind !== 'network' && error.kind !== 'unknown'
}
