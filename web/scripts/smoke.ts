// Runs a whole trade against the deployment in web/.env.local and checks every outcome.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { CallRejected } from "../src/lib/chain.ts";
import * as desk from "../src/lib/desk.ts";
import { loadAuditorSecret, loadDeployment } from "../src/lib/env.ts";
import { closeProver } from "../src/lib/prover.ts";
import { messageId, open, type Envelope } from "../src/lib/sealed.ts";
import { TRADE_ERRORS } from "../src/lib/trade.ts";
import { loadBalance } from "../src/lib/wallets.ts";

const envFile = new URL("../.env.local", import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);
const d = loadDeployment();
const [wanted, amountA, amountB] = [100_000n, 50_000n, 46_000n].map((v) => v * desk.UNIT);
const log = (what: string, proof = "") => console.log(`ok  ${what}${proof && `  ${proof}`}`);
const openAsAuditor = (e: Envelope) =>
  open(e, { kind: "quote", trade: d.trade, from: d.maker, to: d.taker }, loadAuditorSecret());
const refusal = async (run: () => Promise<unknown>) => {
  const e = await run().then(() => assert.fail("expected a refusal"), (e: unknown) => e);
  assert.ok(e instanceof CallRejected, String(e));
  return TRADE_ERRORS[e.code ?? 0] ?? e.message;
};

const makerBefore = await loadBalance("maker", d.tokenA, d.maker);
const takerBefore = await loadBalance("taker", d.tokenB, d.taker);

const request = await desk.requestQuote(wanted);
const requestId = messageId(request);
assert.equal(desk.readRequest(request).amountA, String(wanted));
log("seller opened the buyer's sealed request for 100,000");

const sent = await desk.sendQuote(request, amountA, amountB);
log(`seller answered with 50,000 at a price, quote ${sent.offerId}`, sent.hash);
const { quote } = await desk.readQuote(sent.envelope, requestId);
assert.deepEqual([quote.amountA, quote.amountB], [String(amountA), String(amountB)]);
log("buyer opened the quote and matched it with the ledger");
await assert.rejects(desk.readQuote(sent.envelope, "another request"), /different request/);
assert.throws(() => openAsAuditor(sent.envelope), /cannot open/);
log("auditor cannot open the messages, only the settled trade");

assert.equal(await refusal(() => desk.settle(sent.envelope, requestId, amountB - desk.UNIT)), "TermsNotMet");
log("buyer paying 1 EURC too little refused by the contract (TermsNotMet)");

const settled = await desk.settle(sent.envelope, requestId, amountB);
log("both legs settled in one transaction", settled.hash);
assert.equal(await refusal(() => desk.settle(sent.envelope, requestId, amountB)), "OfferNotFound");
log("second settlement refused (OfferNotFound)");

// `loadBalance` also checks each value against the commitment on the ledger.
const makerAfter = await loadBalance("maker", d.tokenA, d.maker);
const takerAfter = await loadBalance("taker", d.tokenB, d.taker);
assert.equal(makerBefore.value - makerAfter.value, amountA);
assert.equal(takerBefore.value - takerAfter.value, amountB);
log("both balances fell by exactly the agreed amounts");

const audited = await desk.audit(settled.hash);
assert.deepEqual(audited, { amountA: String(amountA), amountB: String(amountB) });
log("auditor decrypted both amounts from the public transaction");

const second = await desk.requestQuote(5n);
const withdrawn = await desk.sendQuote(second, 5n, 5n);
const { hash } = await desk.cancel(withdrawn.offerId);
assert.equal(await refusal(() => desk.settle(withdrawn.envelope, messageId(second), 5n)), "OfferNotFound");
log("cancelled quote cannot settle", hash);
await closeProver();
