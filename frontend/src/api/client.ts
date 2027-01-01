/**
 * Base API client configuration using Axios
 */

import axios, { AxiosInstance, AxiosError, InternalAxiosRequestConfig } from 'axios'
import type { ApiError } from '@/types/api'
import { clearStoredSession } from '@/services/auth/session'

// Environment configuration
const getPreprocessorURL = () => {
  return (import.meta.env.VITE_PREPROCESSOR_URL as string) || 'http://localhost:8001'
}

const getSolverURL = () => {
  return (import.meta.env.VITE_SOLVER_URL as string) || 'http://localhost:8002'
}

const getPostprocessorURL = () => {
  return (import.meta.env.VITE_POSTPROCESSOR_URL as string) || 'http://localhost:8003'
}

const getProjectsURL = () => {
  return (import.meta.env.VITE_PROJECTS_URL as string) || 'http://localhost:8010'
}

const getAuthURL = () => {
  return (import.meta.env.VITE_AUTH_URL as string) || getProjectsURL()
}

// Behind CloudFront with Origin Access Control, CloudFront signs requests to
// the Lambda Function URLs by overwriting the Authorization header. The token
// therefore also travels in X-Access-Token (the backend prefers it), and
// request bodies carry their SHA-256 in x-amz-content-sha256, which the
// Lambda URL signature requires for POST/PUT/PATCH.
const API_BEHIND_CLOUDFRONT = import.meta.env.VITE_API_BEHIND_CLOUDFRONT === 'true'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const setAuthHeaders = (headers: any, token: string) => {
  headers.Authorization = `Bearer ${token}`
  headers['X-Access-Token'] = token
}

export async function sha256Hex(body: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

// Token refresh state management
let isRefreshing = false
let failedQueue: Array<{
  resolve: (token: string) => void
  reject: (error: unknown) => void
}> = []

const processQueue = (error: unknown, token: string | null = null) => {
  failedQueue.forEach((prom) => {
    if (error) {
      prom.reject(error)
    } else if (token) {
      prom.resolve(token)
    }
  })

  failedQueue = []
}

// Refresh token function
const refreshAccessToken = async (): Promise<string> => {
  const refresh_token = localStorage.getItem('refresh_token')
  const authProvider = import.meta.env.VITE_AUTH_PROVIDER as string

  if (!refresh_token) {
    console.error('[Auth] No refresh token available')
    throw new Error('No refresh token available')
  }

  try {
    // Cognito tokens: use Cognito SDK to refresh
    // Local tokens: use backend API
    if (authProvider === 'cognito') {
      // Use the auth service's Cognito SDK refresh
      const { getAuthService } = await import('@/services/auth')
      const authService = getAuthService()
      const tokens = await authService.refreshToken()
      localStorage.setItem('auth_token', tokens.accessToken)
      if (tokens.idToken) {
        localStorage.setItem('id_token', tokens.idToken)
      }
      return tokens.accessToken
    } else {
      // Local auth: use backend refresh endpoint
      const response = await axios.post(`${getAuthURL()}/api/auth/refresh`, {
        refresh_token,
      })

      const { access_token } = response.data
      localStorage.setItem('auth_token', access_token)
      return access_token
    }
  } catch (error) {
    // Refresh failed - clear tokens and redirect to login
    console.error('[Auth] Token refresh failed:', error)
    clearStoredSession()
    window.location.href = '/login'
    throw error
  }
}

// A whole class solving at once exceeds the Lambdas' reserved concurrency; AWS
// then answers 429 (or 503) without running the request. Compute requests have
// no side effects, so the compute clients wait and send them again: exponential
// backoff from 0.25 s to 2 s with jitter, at most 10 retries (about 15 s).
export const THROTTLE_RETRIES = 10
const THROTTLE_BASE_MS = 250
const THROTTLE_MAX_MS = 2000

/** Wait before retry `attempt` (0-based): a random time in the upper half of the ceiling. */
export function throttleRetryDelay(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(THROTTLE_MAX_MS, THROTTLE_BASE_MS * 2 ** attempt)
  return ceiling / 2 + (random() * ceiling) / 2
}

const isThrottled = (status?: number) => status === 429 || status === 503

// AWS puts a function to sleep after a few weeks without calls. The next call is
// refused with a fast 502, without running, until the function is awake (17 s
// measured). A slow 502 is a crash during the work and is not repeated.
export const WAKE_RETRIES = 11
const FAST_502_MS = 5000

/** 1 s, 2 s, then every 3 s: about 30 s in all. */
export const wakeRetryDelay = (attempt: number) => Math.min(3000, 1000 * 2 ** attempt)

interface ClientOptions {
  /** Retry 429/503 answers, and 502 for more than GET; only for idempotent (compute) services. */
  retryThrottled?: boolean
}

type RetryConfig = InternalAxiosRequestConfig & {
  _retry?: boolean
  _throttleRetries?: number
  _wakeRetries?: number
  _sentAt?: number
}

// Create base Axios instance
export const createApiClient = (
  baseURL: string,
  { retryThrottled = false }: ClientOptions = {},
): AxiosInstance => {
  const instance = axios.create({
    baseURL,
    timeout: 300000, // 5 minutes (solver/postprocessor can take time)
    headers: {
      'Content-Type': 'application/json',
    },
  })

  // Request interceptor - add auth token if available
  instance.interceptors.request.use(
    async (config) => {
      ;(config as RetryConfig)._sentAt = Date.now()

      // Development mode: use stub token if auth is disabled
      const authEnabled = import.meta.env.VITE_ENABLE_AUTH === 'true'

      let token = localStorage.getItem('auth_token')

      // If auth is disabled and no token exists, use dev stub
      if (!authEnabled && !token) {
        token = 'dev_stub_token_' + Date.now()
        console.log('[DEV] Using stub JWT token (auth disabled)')
      }

      if (token) {
        setAuthHeaders(config.headers, token)
      }

      if (API_BEHIND_CLOUDFRONT && config.data !== undefined && config.data !== null) {
        // Serialize here so the hash covers exactly the bytes that are sent
        const body = typeof config.data === 'string' ? config.data : JSON.stringify(config.data)
        config.data = body
        config.headers['x-amz-content-sha256'] = await sha256Hex(body)
      }
      return config
    },
    (error) => {
      return Promise.reject(error)
    }
  )

  // Response interceptor - handle errors and token refresh
  instance.interceptors.response.use(
    (response) => response,
    async (error: AxiosError) => {
      const originalRequest = error.config as RetryConfig

      const throttleAttempt = originalRequest?._throttleRetries ?? 0
      if (
        retryThrottled &&
        originalRequest &&
        isThrottled(error.response?.status) &&
        throttleAttempt < THROTTLE_RETRIES
      ) {
        originalRequest._throttleRetries = throttleAttempt + 1
        await new Promise((resolve) => setTimeout(resolve, throttleRetryDelay(throttleAttempt)))
        return instance(originalRequest)
      }

      const wakeAttempt = originalRequest?._wakeRetries ?? 0
      if (
        originalRequest &&
        error.response?.status === 502 &&
        (retryThrottled || originalRequest.method?.toLowerCase() === 'get') &&
        Date.now() - (originalRequest._sentAt ?? 0) < FAST_502_MS &&
        wakeAttempt < WAKE_RETRIES
      ) {
        originalRequest._wakeRetries = wakeAttempt + 1
        await new Promise((resolve) => setTimeout(resolve, wakeRetryDelay(wakeAttempt)))
        return instance(originalRequest)
      }

      const apiError: ApiError = {
        message: error.message,
        status: error.response?.status,
        code: error.code,
        details: error.response?.data as Record<string, unknown>,
      }

      // Handle 401 Unauthorized - attempt token refresh
      if (error.response?.status === 401 && !originalRequest._retry) {
        const errorDetails = {
          url: originalRequest.url,
          method: originalRequest.method,
          hasToken: !!localStorage.getItem('auth_token'),
          authProvider: import.meta.env.VITE_AUTH_PROVIDER,
          timestamp: new Date().toISOString(),
          responseData: error.response?.data,
        }

        console.error('[Auth] ⚠️ RECEIVED 401 UNAUTHORIZED - CHECK THIS BEFORE REDIRECT ⚠️')
        console.error('[Auth] Error details:', errorDetails)

        // Store error details for debugging after redirect
        localStorage.setItem('last_auth_error', JSON.stringify(errorDetails))

        // In dev mode with auth disabled, skip token refresh
        const authEnabled = import.meta.env.VITE_ENABLE_AUTH === 'true'
        if (!authEnabled) {
          console.warn('[DEV] Got 401, but auth is disabled - ignoring')
          return Promise.reject(apiError)
        }

        // Skip refresh for login/register/refresh endpoints
        const isAuthEndpoint = originalRequest.url?.includes('/api/auth/')
        if (isAuthEndpoint) {
          console.error('[Auth] 401 on auth endpoint, clearing tokens and redirecting')
          console.error('[Auth] Error details:', error.response?.data)

          // Store reason for debugging
          localStorage.setItem('logout_reason', 'auth_endpoint_401')

          // Clear tokens and redirect to login
          clearStoredSession()
          window.location.href = '/login'

          // Page is navigating away — suppress error propagation
          return new Promise(() => {})
        }

        if (isRefreshing) {
          // Wait for ongoing refresh to complete
          return new Promise((resolve, reject) => {
            failedQueue.push({ resolve, reject })
          })
            .then((token) => {
              if (originalRequest.headers) {
                setAuthHeaders(originalRequest.headers, String(token))
              }
              return instance(originalRequest)
            })
            .catch((err) => {
              return Promise.reject(err)
            })
        }

        originalRequest._retry = true
        isRefreshing = true

        try {
          const newToken = await refreshAccessToken()
          processQueue(null, newToken)

          if (originalRequest.headers) {
            setAuthHeaders(originalRequest.headers, newToken)
          }

          return instance(originalRequest)
        } catch (refreshError) {
          console.error('[Auth] Token refresh failed, redirect will happen from refreshAccessToken()')
          processQueue(refreshError, null)
          localStorage.setItem('logout_reason', 'token_refresh_failed')
          // Page is navigating to /login — suppress error propagation
          return new Promise(() => {})
        } finally {
          isRefreshing = false
        }
      }

      return Promise.reject(apiError)
    }
  )

  return instance
}

// Create service-specific clients
export const preprocessorClient = createApiClient(getPreprocessorURL(), { retryThrottled: true })
export const solverClient = createApiClient(getSolverURL(), { retryThrottled: true })
export const postprocessorClient = createApiClient(getPostprocessorURL(), { retryThrottled: true })
export const projectsClient = createApiClient(getProjectsURL())
export const authClient = createApiClient(getAuthURL())

// Export URL getters for reference
export { getPreprocessorURL, getSolverURL, getPostprocessorURL, getProjectsURL, getAuthURL }

// Helper function for handling API responses
export const handleApiResponse = <T>(response: { data: T }): T => {
  return response.data
}

// Helper function for handling API errors
export const handleApiError = (error: unknown): ApiError => {
  if (axios.isAxiosError(error)) {
    const detail = error.response?.data?.detail
    let message: string
    if (typeof detail === 'string') {
      message = detail
    } else if (detail && typeof detail === 'object' && typeof detail.message === 'string') {
      message = detail.message
    } else {
      message = error.message
    }
    return {
      message,
      status: error.response?.status,
      code: error.code,
      details: error.response?.data,
    }
  }

  return {
    message: error instanceof Error ? error.message : 'Unknown error',
  }
}
