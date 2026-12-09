/**
 * Registration through the backend (`POST /api/auth/register`), for both auth modes.
 *
 * The backend creates the login (Cognito or local) *and* the profile that waits
 * for admin approval. Signing up straight at Cognito skipped the profile, so
 * new accounts never showed up in the admin's user list.
 */

import { authClient } from '@/api/client'
import type { RegisterData, AuthResponse } from './types'
import type { User } from '@/types/models'

import type { ApiError } from '@/types/api'

/**
 * Status and FastAPI `detail` of a failed request. The client's interceptor
 * rejects with an `ApiError` ({status, details}); a raw axios error
 * ({response: {status, data}}) is accepted too.
 */
function failure(caught: unknown): { status?: number; detail?: unknown } {
  const e = (caught ?? {}) as Partial<ApiError> & {
    response?: { status?: number; data?: { detail?: unknown } }
  }
  return {
    status: e.status ?? e.response?.status,
    detail: e.details?.detail ?? e.response?.data?.detail,
  }
}

/** Readable message from a FastAPI error body (string detail or 422 list). */
function detailMessage(detail: unknown): string | undefined {
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) {
    const messages = detail
      .map((d) => (d && typeof d === 'object' && 'msg' in d ? String(d.msg) : ''))
      .map((m) => m.replace(/^Value error, /, ''))
      .filter(Boolean)
    if (messages.length) return messages.join('; ')
  }
  return undefined
}

export async function registerViaBackend(data: RegisterData): Promise<AuthResponse> {
  try {
    const response = await authClient.post<User>('/api/auth/register', data)
    // No token on registration: the account waits for approval, then the user logs in
    return { user: response.data, tokens: { accessToken: '', refreshToken: undefined } }
  } catch (caught) {
    const { status, detail } = failure(caught)
    if (status === 400 || status === 422) {
      const message = detailMessage(detail) ?? 'Registration failed. Please check your input.'
      throw new Error(message, { cause: caught })
    }
    throw caught
  }
}
