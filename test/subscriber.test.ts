import { beforeEach, describe, expect, it, vi } from "vitest"

import { BASE, BUSINESS, KEY, fakeGrades, quietLogger } from "./fake-grades"

const runs: unknown[] = []
vi.mock("@medusajs/medusa/core-flows", () => ({
  updateCustomersWorkflow: () => ({ run: async (args: unknown) => void runs.push(args) }),
}))

const api = fakeGrades()
vi.stubGlobal("fetch", api.fetch)

const { default: subscriber, config } = await import("../src/subscribers/grades-review-request")

function container(logger = quietLogger()) {
  const graphs: Array<Record<string, unknown>> = []
  const query = {
    graph: async (args: { entity: string; filters: { id: string } }) => {
      graphs.push(args)
      if (args.entity === "fulfillment") return { data: [{ id: args.filters.id, order: { id: "order_01" } }] }
      return {
        data: [
          {
            id: "order_01",
            email: "lena@example.com",
            status: "pending",
            customer_id: "cus_01",
            customer: { id: "cus_01", first_name: "Lena", metadata: null },
          },
        ],
      }
    },
  }
  return {
    graphs,
    logger,
    container: { resolve: (name: string) => ({ query, logger } as Record<string, unknown>)[name] } as any,
  }
}

const options = { enabled: true, apiKey: KEY, businessId: BUSINESS, baseUrl: BASE, delayHours: 2 }

describe("subscriber", () => {
  beforeEach(() => {
    api.calls.length = 0
    api.requests.clear()
    runs.length = 0
  })

  it("listens to delivery.created and order.completed", () => {
    expect(config.event).toEqual(["delivery.created", "order.completed"])
    expect(config.context?.subscriberId).toBe("grades-review-request")
  })

  it("finds the order of a delivered fulfillment, queues one request and marks the customer", async () => {
    const env = container()
    await subscriber({ event: { name: "delivery.created", data: { id: "ful_01" } }, container: env.container, pluginOptions: options } as any)
    expect(env.graphs.map((g) => g.entity)).toEqual(["fulfillment", "order"])
    expect(api.calls).toHaveLength(1)
    expect(api.calls[0].body.external_ref).toBe("medusa:order:order_01")
    expect(api.calls[0].body.delay_minutes).toBe(120)
    expect(runs).toHaveLength(1)
    expect((runs[0] as any).input.selector).toEqual({ id: "cus_01" })
  })

  it("does nothing without enabled: true", async () => {
    const env = container()
    await subscriber({ event: { name: "delivery.created", data: { id: "ful_01" } }, container: env.container, pluginOptions: {} } as any)
    expect(env.graphs).toHaveLength(0)
    expect(api.calls).toHaveLength(0)
  })
})
