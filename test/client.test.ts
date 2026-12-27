import { describe, expect, it } from "vitest"

import { GradesClient, GradesError } from "../src/lib/client"
import { BASE, BUSINESS, KEY, fakeGrades } from "./fake-grades"

const body = { contact: { email: "lena@example.com" }, external_ref: "medusa:order:order_1" }

describe("GradesClient", () => {
  it("sends one review request with the key, an idempotency key and the body", async () => {
    const api = fakeGrades()
    const result = await new GradesClient(KEY, BASE, api.fetch).sendReviewRequest(BUSINESS, body)
    expect(result.data?.status).toBe("scheduled")
    const call = api.calls.at(-1)!
    expect(call.method).toBe("POST")
    expect(call.url).toBe(`${BASE}/companies/${BUSINESS}/review-requests`)
    expect(call.headers.Authorization).toBe(`Bearer ${KEY}`)
    expect(call.headers["Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}$/)
    expect(call.headers["User-Agent"]).toMatch(/^medusa-plugin-grades\//)
    expect(call.body).toEqual(body)
  })

  it("answers the existing request for the same reference", async () => {
    const api = fakeGrades()
    const client = new GradesClient(KEY, BASE, api.fetch)
    const first = await client.sendReviewRequest(BUSINESS, body)
    const again = await client.sendReviewRequest(BUSINESS, body)
    expect(again.data?.id).toBe(first.data?.id)
    expect(again.meta?.existing).toBe(true)
  })

  it("never shows the key in a 401", async () => {
    const api = fakeGrades()
    const error = await new GradesClient("gk_live_wrong", BASE, api.fetch).listBusinesses().catch((e) => e)
    expect(error).toBeInstanceOf(GradesError)
    expect(error.status).toBe(401)
    expect(error.retry).toBe(false)
    expect(error.message).not.toContain("gk_live_wrong")
  })

  it("refuses an empty key and a business id that is not a UUID before any call", async () => {
    const api = fakeGrades()
    await expect(new GradesClient("  ", BASE, api.fetch).listBusinesses()).rejects.toThrow(GradesError)
    await expect(new GradesClient(KEY, BASE, api.fetch).sendReviewRequest("../companies", body)).rejects.toThrow(
      /business ID/
    )
    expect(api.calls).toHaveLength(0)
  })

  it("passes on Grades.com's own refusal as final", async () => {
    const api = fakeGrades()
    api.answers.push([409, { type: "about:blank", title: "Conflict", status: 409, detail: "The customer opted out." }])
    const error = await new GradesClient(KEY, BASE, api.fetch).sendReviewRequest(BUSINESS, body).catch((e) => e)
    expect(error.status).toBe(409)
    expect(error.retry).toBe(false)
    expect(error.message).toContain("The customer opted out.")
  })

  it("marks rate limits, server errors and network trouble for a retry", async () => {
    const api = fakeGrades()
    api.answers.push([429, { title: "Too Many Requests", status: 429 }, { "Retry-After": "30" }])
    api.answers.push([503, "<html>down</html>"])
    api.answers.push(new TypeError("fetch failed"))
    const client = new GradesClient(KEY, BASE, api.fetch)
    const limited = await client.sendReviewRequest(BUSINESS, body).catch((e) => e)
    expect([limited.status, limited.retry]).toEqual([429, true])
    expect(limited.message).toContain("30 seconds")
    const down = await client.sendReviewRequest(BUSINESS, body).catch((e) => e)
    expect([down.status, down.retry]).toEqual([503, true])
    const offline = await client.sendReviewRequest(BUSINESS, body).catch((e) => e)
    expect([offline.status, offline.retry, offline.message]).toEqual([0, true, "Could not reach Grades.com."])
  })

  it("does not serialize the key", () => {
    expect(JSON.stringify({ client: new GradesClient(KEY) })).not.toContain(KEY)
  })
})
