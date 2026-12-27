/**
 * A small client for the Grades.com Reviews API (https://app.grades.com/openapi.json).
 * It does not import Medusa, so it can be tested anywhere.
 */

import { randomUUID } from "node:crypto"

export const BASE_URL = "https://app.grades.com/api/v1"
export const USER_AGENT = "medusa-plugin-grades/1.0.0"
const TIMEOUT_MS = 30_000
const KEY_MESSAGE =
  "Add a valid Grades.com API key (GRADES_API_KEY). Create one at https://my.grades.com/connect."
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * A message that is safe to log. Never contains the API key.
 * `status` is the HTTP status (0 when Grades.com could not be reached); `retry` is true when the
 * same call may work later (network trouble, rate limit, server error).
 */
export class GradesError extends Error {
  constructor(
    message: string,
    public readonly status = 0,
    public readonly retry = false
  ) {
    super(message)
    this.name = "GradesError"
  }
}

/** The Business ID goes into the URL path, so only a real UUID is accepted. */
export function businessId(value: unknown): string {
  const id = String(value ?? "").trim()
  if (!UUID.test(id)) {
    throw new GradesError(
      "The Grades.com business ID must be an ID such as 4b2551e3-0000-4000-8000-000000000000."
    )
  }
  return id.toLowerCase()
}

export type ReviewRequestBody = {
  contact: { name?: string; email?: string; phone?: string; external_id?: string }
  external_ref: string
  delay_minutes?: number
}

export type ReviewRequestResult = {
  data?: { id?: string; status?: string }
  meta?: { existing?: boolean }
}

type FetchLike = typeof fetch

export class GradesClient {
  readonly #apiKey: string
  readonly #baseUrl: string
  readonly #fetch: FetchLike

  constructor(apiKey: string, baseUrl: string = BASE_URL, fetchImpl: FetchLike = fetch) {
    this.#apiKey = (apiKey ?? "").trim()
    this.#baseUrl = (baseUrl || BASE_URL).replace(/\/+$/, "")
    this.#fetch = fetchImpl
  }

  toJSON() {
    return "GradesClient()"
  }

  async #call<T>(method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    const key = this.#apiKey
    if (!key || !/^[\x21-\x7e]+$/.test(key)) {
      throw new GradesError(KEY_MESSAGE, 401)
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${key}`,
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    }
    if (body !== undefined) headers["Content-Type"] = "application/json"
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey

    let response: Response
    try {
      response = await this.#fetch(this.#baseUrl + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch (error) {
      const timedOut = (error as Error)?.name === "TimeoutError"
      throw new GradesError(
        timedOut ? "Grades.com took too long to answer." : "Could not reach Grades.com.",
        0,
        true
      )
    }

    let data: any = null
    try {
      data = await response.json()
    } catch {
      data = null
    }
    const status = response.status
    if (status >= 200 && status < 300) {
      if (!data || typeof data !== "object") {
        throw new GradesError("Grades.com sent an answer this plugin could not read.", status, true)
      }
      return data as T
    }

    let detail = ""
    if (data && typeof data === "object") {
      detail = String(data.detail || data.title || "").slice(0, 500)
    }
    if (status === 401) detail = detail || KEY_MESSAGE
    if (status === 429) {
      detail = detail || "Too many requests."
      const wait = response.headers.get("Retry-After") ?? ""
      if (/^\d+$/.test(wait)) detail += ` Try again in ${wait} seconds.`
    }
    throw new GradesError(
      `${detail || "The request did not work."} (Grades.com, error ${status})`,
      status,
      status === 429 || status >= 500
    )
  }

  /** The businesses (locations) the key can reach. Read-only. */
  async listBusinesses(): Promise<Array<Record<string, unknown>>> {
    const result = await this.#call<{ data?: Array<Record<string, unknown>> }>("GET", "/companies")
    return result.data ?? []
  }

  /**
   * Queues one review request: Grades.com emails (or texts) a real customer.
   * Only called after the store owner turned sending on. The same `external_ref` never sends twice.
   */
  async sendReviewRequest(
    company: string,
    body: ReviewRequestBody,
    idempotencyKey: string = randomUUID()
  ): Promise<ReviewRequestResult> {
    return this.#call<ReviewRequestResult>(
      "POST",
      `/companies/${businessId(company)}/review-requests`,
      body,
      idempotencyKey
    )
  }
}
