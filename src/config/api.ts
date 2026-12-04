import * as v from 'valibot'
import { assetUrl } from '../core/asset-urls'

/**
 * API Configuration - Backend storage manager URL
 * Uses storage.noahcohn.com as the canonical backend
 */
const DEV_API_BASE = 'http://localhost:8000/api'
const PROD_API_BASE = 'https://storage.noahcohn.com/api'
const DEV_ASSET_BASE = 'http://localhost:8000'
const PROD_ASSET_BASE = 'https://storage.noahcohn.com'

/**
 * API Base URL for backend API calls
 * Allow VITE_API_URL override, otherwise use prod/dev logic
 */
export const API_BASE = import.meta.env.VITE_API_URL as string | undefined
  || (import.meta.env.PROD ? PROD_API_BASE : DEV_API_BASE)

const FETCH_TIMEOUT_MS = 4000

/** True when the API base is a real backend, not a same-origin `/api` stub. */
export function isRemoteApiBase(base: string = API_BASE): boolean {
  return /^https?:\/\//i.test(base)
}

function withTimeoutSignal(existing?: AbortSignal | null): { signal: AbortSignal; cancel: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  const cancel = () => clearTimeout(timer)
  if (existing) {
    if (existing.aborted) {
      controller.abort()
      cancel()
    } else {
      existing.addEventListener('abort', () => {
        controller.abort()
        cancel()
      }, { once: true })
    }
  }
  return { signal: controller.signal, cancel }
}

/**
 * Asset Base URL for static files (videos, images, shaders)
 * Allow VITE_ASSET_URL override, otherwise use prod/dev logic
 */
export const ASSET_BASE = import.meta.env.VITE_ASSET_URL as string | undefined
  || (import.meta.env.PROD ? PROD_ASSET_BASE : DEV_ASSET_BASE)

/**
 * Backbox media path: VITE_ASSET_URL override → prod CDN → dev `public/backbox/` bundle.
 */
export function resolveBackboxAssetPath(name: string, ext: string, pack?: string): string {
  return backboxAssetUrl(pack ? `${pack}/${name}.${ext}` : `${name}.${ext}`)
}

/** A path relative to `public/backbox/` (a machine's `VideoRef`), resolved like `resolveBackboxAssetPath`. */
export function backboxAssetUrl(relative: string): string {
  if (import.meta.env.VITE_ASSET_URL) {
    return `${import.meta.env.VITE_ASSET_URL}/pachinball/backbox/${relative}`
  }
  // Bundled with the build (public/backbox → dist/backbox), so production, preview and staging all
  // serve it from their own origin. The CDN copy was a 404 for every file (a console error on every
  // boot, #577); a CDN is still reachable through VITE_ASSET_URL.
  return assetUrl(`backbox/${relative}`)
}

/** Plain-object copy of any `HeadersInit` shape (object, `Headers`, `[name, value][]`). */
export function normalizeHeaders(headers: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!headers) return out
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key] = value
    })
  } else if (Array.isArray(headers)) {
    for (const [key, value] of headers) out[key] = value
  } else {
    Object.assign(out, headers)
  }
  return out
}

/** Methods a retry cannot duplicate (RFC 9110 §9.2.2). POST / PATCH are never retried (#503 A4). */
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS'])

/** True when `apiFetch` may retry a request with this method (no method = GET). */
export function isIdempotentMethod(method: string | undefined): boolean {
  return IDEMPOTENT_METHODS.has((method ?? 'GET').toUpperCase())
}

/**
 * Helper to make API calls with exponential backoff retry logic. Only idempotent methods are
 * retried; a POST is sent once, so a slow-but-committed request can never land twice.
 *
 * The response body is parsed with `schema`, not cast: a body that does not match is a failed
 * request (null, with a warning), exactly like a 4xx.
 */
export async function apiFetch<S extends v.GenericSchema>(
  endpoint: string,
  schema: S,
  options: RequestInit = {}
): Promise<v.InferOutput<S> | null> {
  const trimmedEndpoint = endpoint.trim()
  const resolvedUrl = /^https?:\/\//i.test(trimmedEndpoint)
    ? trimmedEndpoint
    : `${API_BASE}${trimmedEndpoint.startsWith('/') ? trimmedEndpoint : `/${trimmedEndpoint}`}`

  // `options` first, then the merged headers: a caller's `headers` adds to Accept, never replaces it.
  const headers = { Accept: 'application/json', ...normalizeHeaders(options.headers) }
  const maxAttempts = isIdempotentMethod(options.method) ? 3 : 1

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const { signal, cancel } = withTimeoutSignal(options.signal)
    try {
      const response = await fetch(resolvedUrl, {
        ...options,
        headers,
        signal,
      })
      cancel()

      if (!response.ok) {
        // Client errors are permanent — retrying just spams the console (e.g. /api/maps 404 on static hosts).
        if (response.status >= 400 && response.status < 500) {
          console.warn(`[apiFetch] Request failed for ${resolvedUrl}`, new Error(`HTTP ${response.status}`))
          return null
        }
        throw new Error(`HTTP ${response.status} ${response.statusText}`.trim())
      }

      if (response.status === 204) {
        return null
      }

      const body: unknown = await response.json()
      const parsed = v.safeParse(schema, body)
      if (!parsed.success) {
        const issue = parsed.issues[0]
        console.warn(`[apiFetch] Unexpected response from ${resolvedUrl}: ${v.getDotPath(issue) ?? ''} ${issue.message}`.trim())
        return null
      }
      return parsed.output
    } catch (error) {
      cancel()
      if (error instanceof Error && error.name === 'AbortError') {
        console.warn(`[apiFetch] Request timed out for ${resolvedUrl}`)
        return null
      }
      if (attempt === maxAttempts) {
        console.warn(`[apiFetch] Request failed for ${resolvedUrl}`, error)
        return null
      }

      const delayMs = 250 * 2 ** (attempt - 1)
      await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
  }

  return null
}
