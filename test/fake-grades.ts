/** A stand-in for the Grades.com API as a fetch function, so the tests send nothing to anyone. */

export const KEY = "gk_live_for_the_tests"
export const BUSINESS = "4b2551e3-0000-4000-8000-000000000001"
export const BASE = "https://grades.test/api/v1"

export type Call = { method: string; url: string; headers: Record<string, string>; body: any }

export function fakeGrades() {
  const calls: Call[] = []
  const answers: Array<[number, unknown, Record<string, string>?] | Error> = []
  const requests = new Map<string, { id: string; status: string }>()
  let next = 1

  const fetch = (async (url: string, init: RequestInit = {}) => {
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>))
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ method: String(init.method), url: String(url), headers, body })

    const answer = (status: number, data: unknown, extra: Record<string, string> = {}) =>
      new Response(typeof data === "string" ? data : JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json", ...extra },
      })

    if (headers.Authorization !== `Bearer ${KEY}`) {
      return answer(401, { type: "about:blank", title: "Unauthorized", status: 401, detail: "Invalid API key." })
    }
    const queued = answers.shift()
    if (queued instanceof Error) throw queued
    if (queued) return answer(queued[0], queued[1], queued[2])

    const path = String(url).replace(BASE, "")
    if (init.method === "GET" && path === "/companies") {
      return answer(200, { data: [{ uuid: BUSINESS, name: "Wrenfield Outfitters" }] })
    }
    if (init.method === "POST" && path === `/companies/${BUSINESS}/review-requests`) {
      const existing = requests.get(body.external_ref)
      if (existing) return answer(200, { data: existing, meta: { existing: true } })
      const request = { id: `00000000-0000-4000-8000-00000000000${next++}`, status: "scheduled" }
      requests.set(body.external_ref, request)
      return answer(202, { data: request, meta: { existing: false } })
    }
    return answer(404, { type: "about:blank", title: "Not Found", status: 404, detail: "Not Found" })
  }) as unknown as typeof globalThis.fetch

  return { fetch, calls, answers, requests }
}

export function quietLogger() {
  const lines: Array<[string, string]> = []
  return {
    lines,
    info: (message: string) => void lines.push(["info", message]),
    warn: (message: string) => void lines.push(["warn", message]),
    error: (message: string) => void lines.push(["error", message]),
  }
}
