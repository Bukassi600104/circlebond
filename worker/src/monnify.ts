import type { Bindings } from "./shared";
import { fail } from "./shared";

type Data = Record<string, unknown>;

function unavailable(): never {
  fail(
    502,
    "monnify_unavailable",
    "We could not check your payment. Please try again shortly.",
  );
}

function object(value: unknown): value is Data {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type Payment = {
  payment_reference: string;
  transaction_reference: string;
  amount_naira: number;
};

export function matchesPayment(data: Data, payment: Payment) {
  const amount = data.amountPaid;
  // Monnify sends amounts in naira, sometimes as decimal strings.
  const exact =
    amount === payment.amount_naira ||
    (typeof amount === "string" &&
      /^\d+(\.0{1,2})?$/.test(amount) &&
      Number(amount) === payment.amount_naira);
  return (
    exact &&
    // The sandbox query uses currency. Older responses use currencyCode.
    // Require a currency and reject conflicting fields in either payload.
    (data.currency === "NGN" || data.currencyCode === "NGN") &&
    (data.currency === undefined || data.currency === "NGN") &&
    (data.currencyCode === undefined || data.currencyCode === "NGN") &&
    data.paymentReference === payment.payment_reference &&
    data.transactionReference === payment.transaction_reference
  );
}

export function monnify(env: Bindings) {
  const apiKey = env.MONNIFY_API_KEY?.trim();
  const secret = env.MONNIFY_SECRET_KEY?.trim();
  const contract = env.MONNIFY_CONTRACT_CODE?.trim();
  const mode = env.MONNIFY_MODE;
  const sandbox =
    (env.ENVIRONMENT === "sandbox" || env.ENVIRONMENT === "local") &&
    mode === "sandbox" &&
    apiKey?.startsWith("MK_TEST_");
  const live =
    env.ENVIRONMENT === "production" &&
    mode === "live" &&
    !apiKey?.startsWith("MK_TEST_");
  if (!apiKey || !contract || !secret || !mode || (!sandbox && !live)) {
    fail(
      503,
      "payments_disabled",
      "Payments are not available yet. Your circle is safe.",
    );
  }
  const api = sandbox
    ? "https://sandbox.monnify.com"
    : "https://api.monnify.com";
  const sdk = sandbox
    ? "https://sandbox.sdk.monnify.com"
    : "https://sdk.monnify.com";
  const test = env.ENVIRONMENT === "local" ? env.MONNIFY_TEST : undefined;

  async function call(
    path: string,
    authorization: string,
    payload?: Data,
  ): Promise<Data> {
    let receipt: unknown;
    try {
      const request = new Request(api + path, {
        method: payload ? "POST" : "GET",
        headers: {
          Authorization: authorization,
          "Content-Type": "application/json",
        },
        body: payload ? JSON.stringify(payload) : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
      });
      const response = await (test ? test.fetch(request) : fetch(request));
      if (!response.ok) unavailable();
      receipt = await response.json();
    } catch {
      unavailable();
    }
    if (
      !object(receipt) ||
      receipt.requestSuccessful !== true ||
      !object(receipt.responseBody) ||
      (receipt.responseCode !== undefined && receipt.responseCode !== "0")
    )
      unavailable();
    return receipt.responseBody;
  }

  async function bearer() {
    const login = await call(
      "/api/v1/auth/login",
      "Basic " + btoa(apiKey + ":" + secret),
      {},
    );
    if (typeof login.accessToken !== "string" || !login.accessToken)
      unavailable();
    return "Bearer " + login.accessToken;
  }

  return {
    mode,
    async start(
      paymentReference: string,
      amount: number,
      purpose: string,
      circle: {
        id: string;
        email: string;
        display_name: string;
      },
    ) {
      const base = env.APP_ORIGIN || env.BETTER_AUTH_URL;
      if (
        !base ||
        !URL.canParse(base) ||
        (new URL(base).protocol !== "https:" && env.ENVIRONMENT !== "local")
      ) {
        fail(
          503,
          "missing_return_url",
          "We could not open checkout. Please try again later.",
        );
      }
      const redirect = new URL(
        "/circles/" + encodeURIComponent(circle.id),
        base,
      );
      redirect.searchParams.set("paymentReference", paymentReference);
      const result = await call(
        "/api/v1/merchant/transactions/init-transaction",
        await bearer(),
        {
          amount,
          currencyCode: "NGN",
          customerEmail: circle.email,
          customerName: circle.display_name,
          paymentReference,
          paymentDescription: "BondCircle " + purpose + " fee",
          contractCode: contract,
          redirectUrl: redirect.href,
        },
      );
      const { transactionReference, checkoutUrl } = result;
      if (
        result.paymentReference !== paymentReference ||
        typeof transactionReference !== "string" ||
        !transactionReference ||
        typeof checkoutUrl !== "string" ||
        !URL.canParse(checkoutUrl)
      )
        unavailable();
      const checkout = new URL(checkoutUrl);
      if (
        checkout.origin !== sdk ||
        checkout.username ||
        checkout.password ||
        !checkout.pathname.startsWith("/checkout/")
      )
        unavailable();
      return { transactionReference, checkoutUrl: checkout.href };
    },

    async query(reference: string) {
      return call(
        "/api/v2/merchant/transactions/query?paymentReference=" +
          encodeURIComponent(reference),
        await bearer(),
      );
    },

    async event(request: Request) {
      const signature = request.headers.get("monnify-signature");
      if (!signature || !/^[\da-f]{128}$/i.test(signature)) {
        fail(401, "invalid_signature", "We could not verify the sender.");
      }
      const bytes = await request.arrayBuffer();
      if (bytes.byteLength > 64 * 1024)
        fail(413, "event_too_large", "This payment update is too large.");
      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(secret),
        { name: "HMAC", hash: "SHA-512" },
        false,
        ["verify"],
      );
      const mac = Uint8Array.from(signature.match(/../g)!, (pair) =>
        parseInt(pair, 16),
      );
      if (!(await crypto.subtle.verify("HMAC", key, mac, bytes))) {
        fail(401, "invalid_signature", "We could not verify the sender.");
      }
      let event: unknown;
      try {
        event = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        fail(400, "bad_event", "We could not read this payment update.");
      }
      if (!object(event) || typeof event.eventType !== "string")
        fail(400, "bad_event", "Missing payment update type.");
      if (event.eventType !== "SUCCESSFUL_TRANSACTION") return null;
      if (
        !object(event.eventData) ||
        typeof event.eventData.paymentReference !== "string"
      ) {
        fail(400, "bad_event", "Missing payment details.");
      }
      return event.eventData;
    },
  };
}
