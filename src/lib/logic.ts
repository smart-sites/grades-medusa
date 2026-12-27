/**
 * The decisions of the plugin, without Medusa: the options, who to ask, what to send and what an
 * answer means.
 */

import { BASE_URL, GradesError, ReviewRequestBody, ReviewRequestResult } from "./client"

export const TRIGGERS = {
  /** The first fulfillment of the order is marked as delivered (Medusa event `delivery.created`). */
  delivered: "delivery.created",
  /** The order is marked as completed (Medusa event `order.completed`). */
  completed: "order.completed",
} as const

export type Trigger = keyof typeof TRIGGERS

export const MAX_DELAY_HOURS = 720 // the API waits at most 43,200 minutes (30 days)
export const MAX_WINDOW_DAYS = 365

/** The customer metadata key that remembers when Grades.com last accepted a request for them. */
export const ASKED_AT_KEY = "grades_review_requested_at"

export type PluginOptions = {
  /** Off until set to true. */
  enabled?: boolean
  /** A Grades.com API key. Defaults to the GRADES_API_KEY environment variable. Never commit it. */
  apiKey?: string
  /** The Grades.com business (location) the requests are for. Defaults to GRADES_BUSINESS_ID. */
  businessId?: string
  /** "delivered" (default) or "completed". */
  trigger?: Trigger
  /** Hours to wait before Grades.com sends the request, 0 to 720. Default 24. */
  delayHours?: number
  /** Ask the same customer at most once every this many days, 1 to 365. Default 90. */
  windowDays?: number
  /** For tests only. */
  baseUrl?: string
}

export type Settings = {
  enabled: boolean
  apiKey: string
  businessId: string
  trigger: Trigger
  delayHours: number
  windowDays: number
  baseUrl: string
}

function clamp(value: unknown, fallback: number, min: number, max: number): number {
  const number = Number(value)
  if (value === undefined || value === null || value === "" || !Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(Math.trunc(number), max))
}

export function resolveOptions(
  options: Record<string, unknown> | undefined,
  env: Record<string, string | undefined> = process.env
): Settings {
  const o = (options ?? {}) as PluginOptions
  const trigger = o.trigger && o.trigger in TRIGGERS ? o.trigger : "delivered"
  return {
    enabled: o.enabled === true || String(o.enabled).toLowerCase() === "true",
    apiKey: String(o.apiKey ?? env.GRADES_API_KEY ?? "").trim(),
    businessId: String(o.businessId ?? env.GRADES_BUSINESS_ID ?? "").trim(),
    trigger,
    delayHours: clamp(o.delayHours, 24, 0, MAX_DELAY_HOURS),
    windowDays: clamp(o.windowDays, 90, 1, MAX_WINDOW_DAYS),
    baseUrl: String(o.baseUrl || BASE_URL),
  }
}

/** True when sending is on and this Medusa event is the chosen trigger. */
export function watches(settings: Settings, eventName: string): boolean {
  return settings.enabled && TRIGGERS[settings.trigger] === eventName
}

export function cleanEmail(value: unknown): string {
  const address = String(value ?? "").trim()
  if ((address.match(/@/g) ?? []).length !== 1 || /\s/.test(address) || address.length > 254) return ""
  const [local, domain] = address.split("@")
  return local && domain.includes(".") ? address : ""
}

export function cleanPhone(value: unknown): string {
  const phone = String(value ?? "").trim()
  const digits = (phone.match(/\d/g) ?? []).length
  return digits >= 7 && digits <= 15 ? phone.slice(0, 32) : ""
}

/** The fields of a Medusa order the plugin reads (see the subscriber's query). */
export type OrderLike = {
  id: string
  email?: string | null
  customer_id?: string | null
  canceled_at?: string | Date | null
  status?: string | null
  customer?: {
    id?: string
    first_name?: string | null
    last_name?: string | null
    email?: string | null
    phone?: string | null
    metadata?: Record<string, unknown> | null
  } | null
  shipping_address?: {
    first_name?: string | null
    last_name?: string | null
    phone?: string | null
  } | null
  billing_address?: {
    first_name?: string | null
    last_name?: string | null
    phone?: string | null
  } | null
}

export type Contact = { name?: string; email?: string; phone?: string }

/** The person to ask: the order's email first, then the customer's; the phone from the customer or address. */
export function contactDetails(order: OrderLike): Contact {
  const customer = order.customer ?? {}
  const address = order.shipping_address ?? order.billing_address ?? {}
  const fullName = (first?: string | null, last?: string | null) =>
    [first, last].map((part) => String(part ?? "").trim()).filter(Boolean).join(" ")
  const contact: Contact = {
    name: (fullName(customer.first_name, customer.last_name) || fullName(address.first_name, address.last_name)).slice(0, 120),
    email: cleanEmail(order.email) || cleanEmail(customer.email),
    phone:
      cleanPhone(customer.phone) ||
      cleanPhone(order.shipping_address?.phone) ||
      cleanPhone(order.billing_address?.phone),
  }
  return Object.fromEntries(Object.entries(contact).filter(([, value]) => value)) as Contact
}

export function externalRef(orderId: string): string {
  return `medusa:order:${orderId}`.slice(0, 100)
}

/**
 * The body of POST /companies/{business}/review-requests.
 *
 * The same request for every customer: no rating, no satisfaction filter, nothing offered in return.
 * No channel is forced: Grades.com uses the business's campaign, and texts only customers whose
 * consent to texts is on record at Grades.com.
 */
export function requestBody(contact: Contact, order: OrderLike, delayHours: number): ReviewRequestBody {
  const customerKey = order.customer_id || order.customer?.id
  const body: ReviewRequestBody = {
    contact: { ...contact, ...(customerKey ? { external_id: `medusa:${customerKey}`.slice(0, 100) } : {}) },
    external_ref: externalRef(order.id),
  }
  const delay = clamp(delayHours, 0, 0, MAX_DELAY_HOURS) * 60
  if (delay) body.delay_minutes = delay
  return body
}

/** True when Grades.com accepted a request for this customer within the window. */
export function askedRecently(
  metadata: Record<string, unknown> | null | undefined,
  windowDays: number,
  now: Date = new Date()
): boolean {
  const value = metadata?.[ASKED_AT_KEY]
  if (typeof value !== "string") return false
  const at = Date.parse(value)
  if (!Number.isFinite(at)) return false
  return now.getTime() - at < windowDays * 86_400_000 && at <= now.getTime() + 60_000
}

export type Outcome = {
  status: "sent" | "existing" | "not_sent" | "failed" | "skipped"
  message: string
  requestId?: string
  /** True when the subscriber should throw so the event bus may try again. */
  retry?: boolean
}

export function accepted(result: ReviewRequestResult): Outcome {
  const data = result.data ?? {}
  const existing = Boolean(result.meta?.existing)
  let message = existing
    ? "This order already had a review request at Grades.com; nothing new was sent."
    : "Review request queued at Grades.com."
  if (data.status) message += ` Status: ${data.status}.`
  return { status: existing ? "existing" : "sent", message, requestId: data.id ? String(data.id) : undefined }
}

/**
 * Grades.com's own refusals (opted out, asked recently, plan limit) are final; network trouble,
 * rate limits and server errors may be tried again by the event bus.
 */
export function refused(error: GradesError): Outcome {
  if (error.retry) return { status: "failed", message: error.message, retry: true }
  if ([402, 409, 422].includes(error.status)) return { status: "not_sent", message: error.message }
  return { status: "failed", message: error.message }
}
