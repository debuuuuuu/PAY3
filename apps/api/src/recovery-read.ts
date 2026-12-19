import { assertAllowedFetchUrl } from "./x402-service.js";
import { buildX402PaymentHeader, readBoundedJson } from "./x402.js";

export async function readRecoveryResult(url: string, hash: string, allowedUrls: string[]) {
  if (!allowedUrls.includes(url) || !/^[a-f0-9]{64}$/i.test(hash)) {
    throw new Error("Recovery endpoint or proof is invalid");
  }
  assertAllowedFetchUrl(url);
  const response = await fetch(url, {
    method: "GET", redirect: "error", signal: AbortSignal.timeout(15_000),
    headers: { Accept: "application/json", "X-Payment": buildX402PaymentHeader(hash) },
  });
  if (!response.ok || !response.body) throw new Error("Result unavailable");
  return readBoundedJson(response);
}
