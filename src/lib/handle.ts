/**
 * What happens when the chosen Medusa event arrives. Medusa itself is passed in (`Deps`), so this
 * runs in tests with fakes.
 */

import { GradesClient, GradesError } from "./client"
import {
  ASKED_AT_KEY,
  OrderLike,
  Outcome,
  Settings,
  accepted,
  askedRecently,
  contactDetails,
  refused,
  requestBody,
  watches,
} from "./logic"

export type Logger = {
  info: (message: string) => void
  warn: (message: string) => void
  error: (message: string) => void
}

export type Deps = {
  settings: Settings
  /** The order id for the event: the event id for `order.completed`, the fulfillment's order for `delivery.created`. */
  orderIdFor: (eventName: string, id: string) => Promise<string | null | undefined>
  loadOrder: (orderId: string) => Promise<OrderLike | null | undefined>
  /** Writes the customer's metadata (the full object). */
  saveCustomerMetadata: (customerId: string, metadata: Record<string, unknown>) => Promise<void>
  client?: GradesClient
  logger: Logger
  now?: () => Date
}

const PREFIX = "Grades.com:"

/**
 * Handles one event. Logs only ids and the outcome: never names, addresses or review text.
 * Throws when Grades.com could not be reached, so an event bus with retries can try again
 * (safe: the same order never sends twice at Grades.com).
 */
export async function handleEvent(eventName: string, id: unknown, deps: Deps): Promise<Outcome | null> {
  const { settings, logger } = deps
  if (!watches(settings, eventName)) return null
  if (typeof id !== "string" || !id) return null

  const orderId = await deps.orderIdFor(eventName, id)
  if (!orderId) {
    logger.warn(`${PREFIX} no review request, no order was found for ${eventName} ${id}.`)
    return { status: "skipped", message: "No order was found." }
  }
  const skip = (message: string): Outcome => {
    logger.info(`${PREFIX} no review request for order ${orderId}, ${message}`)
    return { status: "skipped", message }
  }

  const order = await deps.loadOrder(orderId)
  if (!order) return skip("the order was not found.")
  if (order.canceled_at || order.status === "canceled" || order.status === "draft") {
    return skip("the order is canceled or a draft.")
  }

  const contact = contactDetails(order)
  if (!contact.email && !contact.phone) {
    return skip("the customer has no email address or phone number.")
  }

  const now = deps.now?.() ?? new Date()
  const customerId = order.customer_id || order.customer?.id || ""
  const metadata = order.customer?.metadata ?? {}
  if (askedRecently(metadata, settings.windowDays, now)) {
    return skip(`this customer was already asked in the last ${settings.windowDays} days.`)
  }

  const client = deps.client ?? new GradesClient(settings.apiKey, settings.baseUrl)
  let outcome: Outcome
  try {
    const result = await client.sendReviewRequest(
      settings.businessId,
      requestBody(contact, order, settings.delayHours)
    )
    outcome = accepted(result)
  } catch (error) {
    if (!(error instanceof GradesError)) throw error
    outcome = refused(error)
  }

  if (outcome.status === "sent" || outcome.status === "existing") {
    if (customerId) {
      try {
        await deps.saveCustomerMetadata(customerId, { ...metadata, [ASKED_AT_KEY]: now.toISOString() })
      } catch {
        logger.warn(`${PREFIX} order ${orderId}: the request was queued, but the customer could not be marked as asked.`)
      }
    }
    logger.info(
      `${PREFIX} order ${orderId}: ${outcome.message}${outcome.requestId ? ` Request ${outcome.requestId}.` : ""}`
    )
    return outcome
  }

  if (outcome.retry) {
    logger.warn(`${PREFIX} order ${orderId}: ${outcome.message} It may be tried again.`)
    throw new GradesError(outcome.message, 0, true)
  }
  const log = outcome.status === "not_sent" ? logger.info : logger.error
  log.call(logger, `${PREFIX} order ${orderId}: not sent. ${outcome.message}`)
  return outcome
}
