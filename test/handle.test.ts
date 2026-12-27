import { describe, expect, it } from "vitest"

import { GradesClient } from "../src/lib/client"
import { Deps, handleEvent } from "../src/lib/handle"
import { ASKED_AT_KEY, OrderLike, requestBody, resolveOptions } from "../src/lib/logic"
import { BASE, BUSINESS, KEY, fakeGrades, quietLogger } from "./fake-grades"

const NOW = new Date("2026-12-27T12:00:00Z")

function order(overrides: Partial<OrderLike> = {}): OrderLike {
  return {
    id: "order_01",
    email: "lena@example.com",
    status: "completed",
    canceled_at: null,
    customer_id: "cus_01",
    customer: { id: "cus_01", first_name: "Lena", last_name: "Alvarez", phone: "+1 212 555 0100", metadata: {} },
    shipping_address: { first_name: "Lena", last_name: "Alvarez", phone: null },
    ...overrides,
  }
}

function setup(options: Record<string, unknown> = {}, orders: Record<string, OrderLike> = { order_01: order() }) {
  const api = fakeGrades()
  const logger = quietLogger()
  const saved: Array<[string, Record<string, unknown>]> = []
  const deps: Deps = {
    settings: resolveOptions({ enabled: true, apiKey: KEY, businessId: BUSINESS, baseUrl: BASE, ...options }, {}),
    orderIdFor: async (eventName, id) => (eventName === "delivery.created" ? { ful_01: "order_01" }[id] : id),
    loadOrder: async (id) => orders[id],
    saveCustomerMetadata: async (id, metadata) => {
      saved.push([id, metadata])
      // One customer record, shared by all of its orders.
      for (const o of Object.values(orders)) if (o.customer_id === id && o.customer) o.customer.metadata = metadata
    },
    client: new GradesClient(KEY, BASE, api.fetch),
    logger,
    now: () => NOW,
  }
  return { api, logger, saved, deps }
}

describe("handleEvent", () => {
  it("does nothing until sending is turned on", async () => {
    const { api, deps } = setup({ enabled: false })
    expect(await handleEvent("delivery.created", "ful_01", deps)).toBeNull()
    expect(api.calls).toHaveLength(0)
  })

  it("only reacts to the chosen trigger", async () => {
    const delivered = setup()
    expect(await handleEvent("order.completed", "order_01", delivered.deps)).toBeNull()
    expect(delivered.api.calls).toHaveLength(0)

    const completed = setup({ trigger: "completed" })
    expect(await handleEvent("delivery.created", "ful_01", completed.deps)).toBeNull()
    expect((await handleEvent("order.completed", "order_01", completed.deps))?.status).toBe("sent")
  })

  it("queues one review request for a delivered order with the same body for every customer", async () => {
    const { api, saved, logger, deps } = setup()
    const outcome = await handleEvent("delivery.created", "ful_01", deps)
    expect(outcome?.status).toBe("sent")
    expect(api.calls).toHaveLength(1)
    expect(api.calls[0].body).toEqual({
      contact: { name: "Lena Alvarez", email: "lena@example.com", phone: "+1 212 555 0100", external_id: "medusa:cus_01" },
      external_ref: "medusa:order:order_01",
      delay_minutes: 1440,
    })
    // No rating, satisfaction or channel field is ever sent.
    expect(Object.keys(api.calls[0].body).sort()).toEqual(["contact", "delay_minutes", "external_ref"])
    expect(saved).toEqual([["cus_01", { [ASKED_AT_KEY]: NOW.toISOString() }]])
    // The log holds ids, never the customer's name or address.
    expect(logger.lines.map(([, line]) => line).join(" ")).not.toMatch(/Lena|example\.com|555/)
  })

  it("asks the same customer at most once within the window", async () => {
    const orders = {
      order_01: order(),
      order_02: order({ id: "order_02" }),
    }
    const { api, deps } = setup({ trigger: "completed", windowDays: 30 }, orders)
    expect((await handleEvent("order.completed", "order_01", deps))?.status).toBe("sent")
    const second = await handleEvent("order.completed", "order_02", deps)
    expect(second?.status).toBe("skipped")
    expect(second?.message).toContain("30 days")
    expect(api.calls).toHaveLength(1)
  })

  it("asks again once the window has passed", async () => {
    const old = new Date(NOW.getTime() - 31 * 86_400_000).toISOString()
    const { api, deps } = setup(
      { windowDays: 30 },
      { order_01: order({ customer: { id: "cus_01", metadata: { [ASKED_AT_KEY]: old, other: "kept" } } }) }
    )
    expect((await handleEvent("delivery.created", "ful_01", deps))?.status).toBe("sent")
    expect(api.calls).toHaveLength(1)
  })

  it("keeps the customer's other metadata", async () => {
    const { saved, deps } = setup({}, { order_01: order({ customer: { id: "cus_01", metadata: { vip: true } } }) })
    await handleEvent("delivery.created", "ful_01", deps)
    expect(saved[0][1]).toEqual({ vip: true, [ASKED_AT_KEY]: NOW.toISOString() })
  })

  it("skips customers with no email address and no phone number", async () => {
    const { api, deps } = setup({}, {
      order_01: order({ email: "not-an-email", customer: { id: "cus_01", phone: "12" }, shipping_address: null }),
    })
    const outcome = await handleEvent("delivery.created", "ful_01", deps)
    expect(outcome?.status).toBe("skipped")
    expect(outcome?.message).toContain("no email address or phone number")
    expect(api.calls).toHaveLength(0)
  })

  it("skips canceled orders and fulfillments without an order", async () => {
    const canceled = setup({}, { order_01: order({ canceled_at: "2026-12-26T00:00:00Z" }) })
    expect((await handleEvent("delivery.created", "ful_01", canceled.deps))?.status).toBe("skipped")
    expect((await handleEvent("delivery.created", "ful_unknown", canceled.deps))?.status).toBe("skipped")
    expect(canceled.api.calls).toHaveLength(0)
  })

  it("never sends twice for the same order", async () => {
    const { api, deps } = setup({ windowDays: 1 })
    await handleEvent("delivery.created", "ful_01", deps)
    deps.now = () => new Date(NOW.getTime() + 2 * 86_400_000)
    const again = await handleEvent("delivery.created", "ful_01", deps)
    expect(again?.status).toBe("existing")
    expect(api.requests.size).toBe(1)
  })

  it("records Grades.com's refusal without marking the customer", async () => {
    const { api, saved, deps } = setup()
    api.answers.push([409, { title: "Conflict", status: 409, detail: "The customer opted out." }])
    const outcome = await handleEvent("delivery.created", "ful_01", deps)
    expect(outcome?.status).toBe("not_sent")
    expect(outcome?.message).toContain("opted out")
    expect(saved).toHaveLength(0)
  })

  it("throws on network trouble so the event bus can try again", async () => {
    const { api, saved, deps } = setup()
    api.answers.push(new TypeError("fetch failed"))
    await expect(handleEvent("delivery.created", "ful_01", deps)).rejects.toThrow("Could not reach Grades.com.")
    expect(saved).toHaveLength(0)
  })

  it("reports a wrong key without showing it", async () => {
    const { api, logger, deps } = setup({ apiKey: "gk_live_wrong" })
    deps.client = new GradesClient("gk_live_wrong", BASE, api.fetch)
    const outcome = await handleEvent("delivery.created", "ful_01", deps)
    expect(outcome?.status).toBe("failed")
    expect(logger.lines.flat().join(" ")).not.toContain("gk_live_wrong")
  })
})

describe("options", () => {
  it("defaults to off, delivered, 24 hours and 90 days, with the key from the environment", () => {
    expect(resolveOptions(undefined, { GRADES_API_KEY: "gk_live_env", GRADES_BUSINESS_ID: BUSINESS })).toEqual({
      enabled: false,
      apiKey: "gk_live_env",
      businessId: BUSINESS,
      trigger: "delivered",
      delayHours: 24,
      windowDays: 90,
      baseUrl: "https://app.grades.com/api/v1",
    })
  })

  it("keeps the delay and window inside what Grades.com accepts", () => {
    const settings = resolveOptions({ delayHours: 10_000, windowDays: 0, trigger: "nonsense" }, {})
    expect([settings.delayHours, settings.windowDays, settings.trigger]).toEqual([720, 1, "delivered"])
    expect(requestBody({ email: "a@b.co" }, order(), 720).delay_minutes).toBe(43_200)
    expect(requestBody({ email: "a@b.co" }, order(), 0)).not.toHaveProperty("delay_minutes")
  })
})
