import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { updateCustomersWorkflow } from "@medusajs/medusa/core-flows"

import { handleEvent } from "../lib/handle"
import { OrderLike, TRIGGERS, resolveOptions } from "../lib/logic"

const ORDER_FIELDS = [
  "id",
  "email",
  "status",
  "canceled_at",
  "customer_id",
  "customer.id",
  "customer.first_name",
  "customer.last_name",
  "customer.email",
  "customer.phone",
  "customer.metadata",
  "shipping_address.first_name",
  "shipping_address.last_name",
  "shipping_address.phone",
  "billing_address.first_name",
  "billing_address.last_name",
  "billing_address.phone",
]

/**
 * Queues one Grades.com review request when an order's first fulfillment is delivered
 * (`delivery.created`, the default) or when an order is completed (`order.completed`).
 * Does nothing until the plugin option `enabled` is true.
 */
export default async function gradesReviewRequest({
  event,
  container,
  pluginOptions,
}: SubscriberArgs<{ id: string }>) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  await handleEvent(event.name, event.data?.id, {
    settings: resolveOptions(pluginOptions),
    logger,
    orderIdFor: async (eventName, id) => {
      if (eventName === TRIGGERS.completed) return id
      const { data } = await query.graph({
        entity: "fulfillment",
        fields: ["id", "order.id"],
        filters: { id },
      })
      return (data?.[0] as { order?: { id?: string } } | undefined)?.order?.id
    },
    loadOrder: async (orderId) => {
      const { data } = await query.graph({
        entity: "order",
        fields: ORDER_FIELDS,
        filters: { id: orderId },
      })
      return data?.[0] as unknown as OrderLike | undefined
    },
    saveCustomerMetadata: async (customerId, metadata) => {
      await updateCustomersWorkflow(container).run({
        input: { selector: { id: customerId }, update: { metadata } },
      })
    },
  })
}

export const config: SubscriberConfig = {
  event: [TRIGGERS.delivered, TRIGGERS.completed],
  context: { subscriberId: "grades-review-request" },
}
