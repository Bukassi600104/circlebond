# Creator fees

Only the Nigerian creator pays BondCircle. Members transfer money directly to the collector. These routes cannot accept a contribution, credit a receipt or alter a balance sheet. All amounts use whole naira.

## API

Routes below start at `/api/v1`. `C` means `/circles/{id}`. Except for published pricing and the signed webhook, each route requires the creator session.

| Method and path                | Request                                                                                             | Result                                                                            |
| ------------------------------ | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| GET /pricing                   | None                                                                                                | NGN tiers, 30 day periods, monthly percentage, upgrade amount and order threshold |
| POST C/quote                   | `{ "purpose": "publish" }`, `{ "purpose": "extension", "months": 2 }` or `{ "purpose": "upgrade" }` | Tier, version, base fee, extra months, price per month and total in naira         |
| POST C/activation              | `{ "version": 1 }`                                                                                  | Publish checkout with fee, paymentReference and checkoutUrl                       |
| POST C/extensions              | `{ "version": 2, "months": 2 }`                                                                     | Extension checkout for an active circle past its deadline                         |
| POST C/upgrade                 | `{ "version": 2 }`                                                                                  | Ceremony checkout after 25 orders, excluding cancelled orders                     |
| POST C/activation/verify       | `{ "paymentReference": "..." }` or `{}` for latest                                                  | Payment status for any of the three operations                                    |
| POST /payments/monnify/webhook | Original Monnify event bytes and `monnify-signature`                                                | Acknowledgement after verification                                                |

Send the version shown in the quote with checkout. A stale version returns 409. The server calculates the fee again at checkout. It derives Gift and Support tiers from capacity and actual membership, and Aso ebi from estimated buyers and orders across the ceremony. One 30 day period is included. Each further 30 day period or part costs one fifth of the base fee. A ceremony upgrade costs ₦15,000 once. Future months use the large ceremony rate. An extension starts from its verified payment time.

An existing pending checkout with the same quote can be reopened for up to 40 minutes. For a conflict, call verification before retrying. A verified expired or failed transaction allows a new attempt. A pending transaction keeps its reservation to prevent double charging. A paid transaction with a changed circle goes to `review`. Support should reconcile its reference against the provider and the saved quote before resolving it. Do not ask the creator to pay again.

## Configuration and checks

Store `MONNIFY_API_KEY`, `MONNIFY_SECRET_KEY` and `MONNIFY_CONTRACT_CODE` as separate Worker secrets. Use a dedicated sandbox contract with the merchant bearing the transaction fee. Set `MONNIFY_MODE` to `sandbox` in the sandbox environment. Set `APP_ORIGIN` to the trusted HTTPS web origin. The fallback is `BETTER_AUTH_URL`. The return page at `/circles/{id}` uses the payment reference to request verification. A redirect never changes circle state.

Production rejects sandbox configuration. A switch to live mode and live credentials requires Tony's separate approval. The local test service binding is ignored outside local execution. Tests generate ephemeral credentials and make no external payments.

1. Run `node --test tests/fees.test.mjs` in `worker` to exercise local D1, Workers and a simulated provider.
2. For the separate sandbox proof, configure the sandbox webhook to send successful transactions to the HTTPS Worker at `/api/v1/payments/monnify/webhook`. Restrict incoming webhook traffic at the edge to [Monnify's published origin](https://developers.monnify.com/docs/webhooks).
3. Publish a test creator's draft with sandbox checkout. Follow [Monnify's transfer simulator instructions](https://developers.monnify.com/blog/testing-pay-with-transfer-on-monnify-sandbox). Use the sandbox simulator only.
4. Compare the quote with the simulator amount and verify from the creator session. Confirm one paid attempt, one active circle, and an unchanged version on replay. Record only redacted evidence. Keep checkout URLs and provider credentials private.

## Implementation references

The Worker uses [hosted checkout](https://developers.monnify.com/docs/collections/one-time-payments/checkout-api), [transaction lookup](https://developers.monnify.com/docs/collections/manage-payments/verify-transactions), and [webhook signatures](https://developers.monnify.com/docs/webhooks). [Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/) verifies the raw HMAC before JSON parsing. A successful event still needs an independent provider query, both references, PAID status, NGN and the exact fee. A unique reservation and a [D1 batch](https://developers.cloudflare.com/d1/worker-api/d1-database/) apply the fee and record settlement once, even if the webhook and creator poll arrive together.
