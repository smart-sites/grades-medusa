# Grades.com Reviews for Medusa

Ask every customer for a review after their order arrives, straight from your Medusa v2 store. When an order's
first fulfillment is marked as delivered (or, if you prefer, when the order is completed), this plugin queues one
review request through [Grades.com](https://www.grades.com), which emails (or texts) the customer a link to your
review page on Google and the other review sites you chose.

- Works with Medusa v2 (`@medusajs/framework` and `@medusajs/medusa` 2.4 or later). Tested against 2.25.5.
- Off until you set `enabled: true`.
- The same request for every customer: no rating question first, no filtering by satisfaction, nothing offered
  in return.
- At most one request per customer within a window you choose (90 days by default), and never two for the
  same order.
- Customers without an email address or a phone number are skipped.
- No review text is ever stored in Medusa. The logs hold order and request IDs only, never names or addresses.

## Install

```bash
npm install medusa-plugin-grades
```

## Set up

1. You need a Grades.com account with Review Generation (every plan, with a 14-day trial):
   https://www.grades.com/pricing
2. Open https://my.grades.com/connect and create an API key with the `reviews:write` and `companies:read`
   scopes. It starts with `gk_live_`.
3. Put the key and your business ID in the store's environment (never in code or in git):

   ```bash
   GRADES_API_KEY=gk_live_...
   GRADES_BUSINESS_ID=4b2551e3-0000-4000-8000-000000000000
   ```

   The business ID is the ID of the location in Grades.com (the `uuid` that `GET /api/v1/companies` returns
   for your key, also shown in my.grades.com).
4. Add the plugin to `medusa-config.ts`:

   ```ts
   module.exports = defineConfig({
     // ...
     plugins: [
       {
         resolve: "medusa-plugin-grades",
         options: {
           enabled: true,          // off until true
           trigger: "delivered",   // or "completed"
           delayHours: 24,         // 0 to 720
           windowDays: 90,         // 1 to 365
         },
       },
     ],
   })
   ```

5. Restart the Medusa server.

The wording, the review sites, the reminders and the sender name come from your campaign in Grades.com
(**Review Generation** in https://my.grades.com).

## Options

| Option | Default | What it does |
|---|---|---|
| `enabled` | `false` | Nothing is sent until this is `true`. |
| `apiKey` | `process.env.GRADES_API_KEY` | The Grades.com API key. Prefer the environment variable. |
| `businessId` | `process.env.GRADES_BUSINESS_ID` | The Grades.com business (location) the requests are for. |
| `trigger` | `"delivered"` | `"delivered"`: the first fulfillment of the order is marked as delivered (Medusa event `delivery.created`). `"completed"`: the order is completed (`order.completed`). |
| `delayHours` | `24` | Hours Grades.com waits before sending, 0 to 720. |
| `windowDays` | `90` | Ask the same customer at most once every this many days, 1 to 365. |

## What happens on the event

| Situation | What the plugin does |
|---|---|
| `enabled` is not `true`, or the event is not the chosen trigger | Nothing |
| The order is canceled or a draft | Logs a line, sends nothing |
| The customer has no email address and no phone number | Logs a line, sends nothing |
| Grades.com accepted a request for this customer within the window | Logs a line, sends nothing |
| Otherwise | Sends one request to Grades.com and logs the result |

When Grades.com accepts the request, the plugin writes the time in the customer's metadata
(`grades_review_requested_at`); that is how the window is kept. Grades.com's own refusals (the customer opted
out, was asked recently at Grades.com, or the plan's monthly limit was reached) are logged and final. When
Grades.com cannot be reached or answers with a server error, the subscriber throws, so an event bus with retries
(such as the Redis event bus) can try again. A retry never sends twice: the request carries
`external_ref: medusa:order:<order id>`, and Grades.com answers the existing request for the same reference.

## What data is sent to Grades.com

One `POST https://app.grades.com/api/v1/companies/{business}/review-requests` per request, with:

| Field | Value |
|---|---|
| `contact.name` | The customer's first and last name, else the shipping or billing address name |
| `contact.email` | The order email, else the customer's email |
| `contact.phone` | The customer's phone, else the shipping or billing address phone |
| `contact.external_id` | `medusa:` + the customer ID, so Grades.com keeps one contact per customer |
| `external_ref` | `medusa:order:` + the order ID; the same reference never sends twice |
| `delay_minutes` | Your delay, in minutes |

Nothing else: no amounts, items, addresses or notes. The API key goes only in the `Authorization` header.
Grades.com texts a customer only when that customer's consent to texts is on record in Grades.com, and every
message has an unsubscribe link or STOP.

## Development

```bash
npm ci
npm run typecheck
npm test          # vitest, with a stand-in for the Grades.com API: nothing is sent to anyone
npm run build     # medusa plugin:build
```

To try it in a local store, use `npx medusa plugin:develop` here and `npx medusa plugin:add medusa-plugin-grades`
in the store (Medusa's local plugin workflow).

## Links

- Grades.com: https://www.grades.com
- Reviews API: https://app.grades.com/openapi.json
- Support: support@grades.com

MIT License.
