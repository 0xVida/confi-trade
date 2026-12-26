// offer encoding, maker auth and settlement tx builders
import { createHash } from "node:crypto";
import {
  Address,
  Keypair,
  Operation,
  authorizeInvocation,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";
import { NETWORK, latestLedger } from "./chain.ts";
import { bytes, struct } from "./confidential.ts";
import * as c from "./crypto.ts";
import { prove } from "./prover.ts";

export const TRADE_ERRORS: Record<number, string> = {
  1: "InvalidVerificationKey",
  2: "SameToken",
  3: "SelfTrade",
  4: "InvalidExpiry",
  5: "OfferNotFound",
  6: "OfferExpired",
  7: "OfferNotExpired",
  8: "WrongMakerLeg",
  9: "InvalidTransferData",
  10: "InvalidProofLength",
  11: "TermsNotMet",
};

export interface Offer {
  maker: string;
  taker: string;
  tokenA: string;
  tokenB: string;
  hTerms: bigint;
  legA: Uint8Array;
  expiry: bigint;
}

export const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest();
const addr = (a: string) => new Address(a).toScVal();
const u64 = (v: bigint) => nativeToScVal(v, { type: "u64" });

export const offerScVal = (o: Offer) =>
  struct({
    maker: addr(o.maker),
    taker: addr(o.taker),
    token_a: addr(o.tokenA),
    token_b: addr(o.tokenB),
    leg_a_hash: bytes(sha256(o.legA)),
    h_terms: bytes(c.fieldBytes(o.hTerms)),
    expiry: u64(o.expiry),
  });

export function proveTerms(
  a: { value: bigint; blinding: bigint },
  b: { value: bigint; blinding: bigint },
  salt: bigint,
): Promise<Buffer> {
  const [ca, cb] = [a, b].map((o) => c.commit(o.value, o.blinding).toAffine());
  return prove("dvp_match", {
    c_a_x: ca.x,
    c_a_y: ca.y,
    c_b_x: cb.x,
    c_b_y: cb.y,
    h_terms: c.hashTerms(a.value, b.value, salt),
    v_a: a.value,
    r_a: a.blinding,
    v_b: b.value,
    r_b: b.blinding,
    salt,
  });
}

function invocation(
  contract: string,
  fn: string,
  args: xdr.ScVal[],
  subInvocations: xdr.SorobanAuthorizedInvocation[] = [],
) {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(contract).toScAddress(),
        functionName: fn,
        args,
      }),
    ),
    subInvocations,
  });
}

const transferCall = (token: string, from: string, to: string, data: Uint8Array) =>
  invocation(token, "confidential_transfer", [addr(from), addr(to), bytes(data)]);

// maker pre-signs only (offerId, sha256(legA)) + their token transfer; contract proof covers legB
export async function signMakerLeg(
  trade: string,
  offerId: bigint,
  offer: Offer,
  maker: Keypair,
  validForLedgers: number,
): Promise<string> {
  const { sequence } = await latestLedger();
  const entry = await authorizeInvocation({
    signer: maker,
    validUntilLedgerSeq: sequence + validForLedgers,
    networkPassphrase: NETWORK.passphrase,
    invocation: invocation(
      trade,
      "settle",
      [u64(offerId), bytes(sha256(offer.legA))],
      [transferCall(offer.tokenA, offer.maker, offer.taker, offer.legA)],
    ),
  });
  return entry.toXDR("base64");
}

// build settle op (taker must be tx source)
export function settleOperation(
  trade: string,
  offerId: bigint,
  offer: Pick<Offer, "maker" | "taker" | "tokenB" | "legA">,
  legB: Uint8Array,
  proof: Uint8Array,
  makerAuth: string,
) {
  const args = [u64(offerId), bytes(offer.legA), bytes(legB), bytes(proof)];
  const takerAuth = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: invocation(trade, "settle", args, [
      transferCall(offer.tokenB, offer.taker, offer.maker, legB),
    ]),
  });
  return Operation.invokeContractFunction({
    contract: trade,
    function: "settle",
    args,
    auth: [xdr.SorobanAuthorizationEntry.fromXDR(makerAuth, "base64"), takerAuth],
  });
}
