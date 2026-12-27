import assert from "node:assert/strict";
import { test } from "node:test";
import { CallRejected, withRetry } from "../src/lib/chain.ts";
import { TRADE_ERRORS } from "../src/lib/trade.ts";

test("CallRejected extracts contract error codes and crypto flags", () => {
  const err = new CallRejected("HostError: Error(Contract, #11)\nEvent log...");
  assert.equal(err.code, 11);
  assert.equal(TRADE_ERRORS[err.code!], "TermsNotMet");
  assert.equal(err.crypto, false);

  const cryptoErr = new CallRejected("HostError: Error(Crypto, InvalidInput)");
  assert.equal(cryptoErr.code, undefined);
  assert.equal(cryptoErr.crypto, true);
});

test("withRetry retries transient 503 errors and stops immediately on non-transient errors", async () => {
  let attempts = 0;
  const ok = await withRetry(async () => {
    attempts++;
    if (attempts < 2) throw new Error("Request failed with status code 503");
    return "settled";
  });
  assert.equal(ok, "settled");
  assert.equal(attempts, 2);

  let nonRetryAttempts = 0;
  await assert.rejects(
    () =>
      withRetry(async () => {
        nonRetryAttempts++;
        throw new Error("Invalid contract id");
      }),
    /Invalid contract id/,
  );
  assert.equal(nonRetryAttempts, 1);
});
