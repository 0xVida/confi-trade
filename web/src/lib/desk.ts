import { Contract, nativeToScVal, scValToNative } from "@stellar/stellar-sdk";
import { latestLedger, server, submit, view, withRetry } from "./chain.ts";
import {
  accountOn,
  buildTransfer,
  decodeTransfer,
  openAsAuditor,
  openAsRecipient,
} from "./confidential.ts";
import * as c from "./crypto.ts";
import { loadAuditorSecret, loadDeployment, loadDesk } from "./env.ts";
import { messageId, open, seal, type Envelope } from "./sealed.ts";
import { offerScVal, proveTerms, settleOperation, sha256, signMakerLeg, type Offer } from "./trade.ts";
import { accountOnLedger, clearOffer, loadBalance, recordOffer, recordSettlement } from "./wallets.ts";

export const UNIT = 10_000_000n;
const QUOTE_SECS = 300n;
const MAKER_AUTH_LEDGERS = 90; // slight buffer past QUOTE_SECS, contract checks exact timestamp


export interface QuoteRequest {
  amountA: string;
}

export interface Quote {
  requestId: string;
  offerId: string;
  amountA: string;
  amountB: string;
  salt: string;
  legA: string;
  makerAuth: string;
}

const pvkOf = async (token: string, address: string) =>
  c.pointFromBytes((await accountOnLedger(token, address)).viewing_public_key);

export async function requestQuote(amountA: bigint): Promise<Envelope> {
  const d = loadDeployment();
  const request: QuoteRequest = { amountA: String(amountA) };
  return seal(
    { kind: "request", trade: d.trade, to: d.maker },
    await pvkOf(d.tokenA, d.maker),
    loadDesk("TAKER").keypair,
    request,
  );
}

export function readRequest(envelope: Envelope): QuoteRequest {
  const d = loadDeployment();
  const { vk } = accountOn(d.tokenA, d.maker, loadDesk("MAKER").sk);
  return open(envelope, { kind: "request", trade: d.trade, from: d.taker, to: d.maker }, vk);
}


export async function sendQuote(request: Envelope, amountA: bigint, amountB: bigint) {
  readRequest(request); // verify buyer signature before quoting
  const d = loadDeployment();
  const { keypair, sk } = loadDesk("MAKER");
  const salt = c.randomField();
  const buyerPvk = await pvkOf(d.tokenA, d.taker);
  const leg = await buildTransfer({
    token: d.tokenA,
    from: accountOn(d.tokenA, d.maker, sk),
    balance: await loadBalance("maker", d.tokenA, d.maker),
    recipientPvk: buyerPvk,
    auditorKey: c.mulH(loadAuditorSecret()),
    amount: amountA,
  });
  const { closeTime } = await latestLedger();
  const offer: Offer = {
    maker: d.maker,
    taker: d.taker,
    tokenA: d.tokenA,
    tokenB: d.tokenB,
    hTerms: c.hashTerms(amountA, amountB, salt),
    legA: leg.data,
    expiry: BigInt(closeTime) + QUOTE_SECS,
  };
  const { hash, value } = await submit(keypair, [
    new Contract(d.trade).call("create_offer", offerScVal(offer)),
  ]);
  const offerId = value as bigint;
  await recordOffer(String(offerId), leg.after);
  const quote: Quote = {
    requestId: messageId(request),
    offerId: String(offerId),
    amountA: String(amountA),
    amountB: String(amountB),
    salt: String(salt),
    legA: leg.data.toString("base64"),
    makerAuth: await signMakerLeg(d.trade, offerId, offer, keypair, MAKER_AUTH_LEDGERS),
  };
  const envelope = seal({ kind: "quote", trade: d.trade, to: d.taker }, buyerPvk, keypair, quote);
  return { hash, offerId: quote.offerId, envelope };
}

export async function readQuote(envelope: Envelope, requestId: string) {
  const d = loadDeployment();
  const { vk } = accountOn(d.tokenA, d.taker, loadDesk("TAKER").sk);
  const quote = open<Quote>(
    envelope,
    { kind: "quote", trade: d.trade, from: d.maker, to: d.taker },
    vk,
  );
  if (quote.requestId !== requestId) throw new Error("This quote answers a different request");

  const legA = Buffer.from(quote.legA, "base64");
  const incoming = openAsRecipient(legA, vk);
  if (incoming.value !== BigInt(quote.amountA)) {
    throw new Error("The seller's transfer does not carry the amount in the quote");
  }
  const id = nativeToScVal(BigInt(quote.offerId), { type: "u64" });
  const posted = await view(d.trade, "get_offer", id);
  const terms = c.hashTerms(incoming.value, BigInt(quote.amountB), BigInt(quote.salt));
  const matches =
    posted.maker === d.maker &&
    posted.taker === d.taker &&
    posted.token_a === d.tokenA &&
    posted.token_b === d.tokenB &&
    c.fieldBytes(terms).equals(posted.h_terms) &&
    sha256(legA).equals(posted.leg_a_hash);
  if (!matches) throw new Error("The offer on the ledger does not match the quote");
  return { quote, legA, incoming, expiry: Number(posted.expiry) };
}

export async function settle(envelope: Envelope, requestId: string, pay: bigint) {
  const d = loadDeployment();
  const { keypair, sk } = loadDesk("TAKER");
  const { quote, legA, incoming } = await readQuote(envelope, requestId);
  const leg = await buildTransfer({
    token: d.tokenB,
    from: accountOn(d.tokenB, d.taker, sk),
    balance: await loadBalance("taker", d.tokenB, d.taker),
    recipientPvk: await pvkOf(d.tokenB, d.maker),
    auditorKey: c.mulH(loadAuditorSecret()),
    amount: pay,
  });
  const started = Date.now();
  // if buyer short-pays, this is still a valid proof of the wrong amount; contract catches it via h_terms
  const proof = await proveTerms(incoming, { value: pay, blinding: leg.blinding }, BigInt(quote.salt));
  const proofMs = Date.now() - started;
  const { hash } = await submit(keypair, [
    settleOperation(d.trade, BigInt(quote.offerId), { ...d, legA }, leg.data, proof, quote.makerAuth),
  ]);
  await recordSettlement(quote.offerId, leg.after);
  return { hash, proofMs };
}


async function legsOf(hash: string): Promise<[Uint8Array, Uint8Array]> {
  const tx = await withRetry(() => server.getTransaction(hash));
  if (tx.status !== "SUCCESS") throw new Error("No such settlement on the ledger");
  const envelope = tx.envelopeXdr as unknown as {
    v1?: { tx?: { operations?: { body?: { invokeHostFunctionOp?: { hostFunction?: { invokeContract?: { args?: never[] } } } } }[] } };
  };
  const args = envelope?.v1?.tx?.operations?.[0]?.body?.invokeHostFunctionOp?.hostFunction?.invokeContract?.args;
  if (!args || args.length < 3) throw new Error("Not a settlement transaction");
  const legA = scValToNative(args[1]);
  const legB = scValToNative(args[2]);
  if (!(legA instanceof Uint8Array) || !(legB instanceof Uint8Array)) {
    throw new Error("Not a settlement transaction");
  }
  return [legA, legB];
}

export async function audit(hash: string) {
  const [a, b] = (await legsOf(hash)).map((leg) => openAsAuditor(leg, loadAuditorSecret()));
  return { amountA: String(a.value), amountB: String(b.value) };
}

export async function publicView(hash: string) {
  const [a, b] = (await legsOf(hash)).map((leg) => `0x${Buffer.from(decodeTransfer(leg).c_transfer).toString("hex")}`);
  return { commitmentA: a, commitmentB: b };
}

export async function cancel(offerId: string) {
  const op = new Contract(loadDeployment().trade).call(
    "cancel_offer",
    nativeToScVal(BigInt(offerId), { type: "u64" }),
  );
  const res = await submit(loadDesk("MAKER").keypair, [op]);
  await clearOffer(offerId);
  return res;
}
