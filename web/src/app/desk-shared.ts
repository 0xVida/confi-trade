import type { Envelope } from "../lib/sealed.ts";
import type { DeskRequest } from "./api/desk/route.ts";

export const EXPLORER = "https://stellar.expert/explorer/testnet";
export const START_RATE = 0.92;
export const linkClass = "underline underline-offset-4";

export interface QuoteReqState {
  envelope: Envelope;
  requestId: string;
  amountA: string;
}

export interface QuoteState {
  hash: string;
  offerId: string;
  envelope: Envelope;
  amountA: string;
  amountB: string;
  expiry: number;
}

export interface SettlementState {
  hash: string;
  proofMs: number;
  commitmentA: string;
  commitmentB: string;
}

export interface AuditState {
  amountA: string;
  amountB: string;
}

export class Refused extends Error {}

export async function ask<T>(request: DeskRequest): Promise<T> {
  const res = await fetch("/api/desk", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  const text = await res.text();
  let body: { refused?: string; error?: string };
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`Server returned HTTP ${res.status}. Please retry.`);
  }
  if (body.refused) throw new Refused(body.refused);
  if (body.error) throw new Error(body.error);
  if (!res.ok) throw new Error(`Request failed (HTTP ${res.status}).`);
  return body as T;
}

export const REFUSALS: Record<string, string> = {
  InvalidVerificationKey: "The contract verification key is invalid.",
  SameToken: "Both legs cannot use the same token.",
  SelfTrade: "The buyer and seller cannot be the same account.",
  InvalidExpiry: "The quote expiry window is out of bounds.",
  OfferNotFound: "The quote was cancelled or has already settled.",
  OfferExpired: "The quote has expired. Start again and ask for a new one.",
  OfferNotExpired: "This quote has not expired yet.",
  WrongMakerLeg: "The seller's signed transfer does not match the offer on the ledger.",
  InvalidTransferData: "One of the confidential transfer payloads is malformed.",
  InvalidProofLength: "The UltraHonk proof has an invalid byte length.",
  TermsNotMet:
    "The contract rejected this valid proof for a smaller amount before hitting the ledger, so 0 tokens moved and no transaction hash was created.",
};

export const money = (n: string) => Number(n || 0).toLocaleString("en-US");
export const excerpt = (e: Envelope) => `${e.box.slice(0, 64)}…`;
export const shortHex = (h: string) => (h.length > 22 ? `${h.slice(0, 12)}…${h.slice(-8)}` : h);

export interface GuideCopy {
  badge: string;
  title: string;
  body: string;
}

export const GUIDE_STEPS: Record<1 | 2 | 3 | 4 | 5, GuideCopy> = {
  1: {
    badge: "Step 1 · Acting as Buyer",
    title: "Seal a quote request to the seller's viewing key",
    body: "Enter how much cUSDC you want and click Ask for a quote. Your request is encrypted to the seller's public viewing key and sent via an off-chain relay (or optionally posted on-chain as ciphertext to avoid a relay), so the relay cannot see how much you want to buy.",
  },
  2: {
    badge: "Step 2 · Acting as Seller",
    title: "Sealed request arrived. Only your key can open it.",
    body: "The highlighted base64 string below is the encrypted request from the relay (in production, the seller's device pulls and decrypts it locally). Set a size & price and click Send quote to post the offer on Stellar and pre-authorize leg A.",
  },
  3: {
    badge: "Step 3 · Acting as Buyer",
    title: "Seller locked the offer on Stellar and can go offline",
    body: "Click Test underpay first to watch Stellar refuse a valid UltraHonk proof for a smaller amount (TermsNotMet, 0 moved). Then click Accept and pay to settle both legs atomically in 1 transaction.",
  },
  4: {
    badge: "Step 4 · Acting as Auditor",
    title: "Settled on Stellar. Everyone sees only 0x… commitments.",
    body: "Both legs moved in 1 transaction with zero plaintext amounts on-chain. Click Open with auditor's key below to re-fetch this exact transaction from Stellar Testnet and decrypt both amounts.",
  },
  5: {
    badge: "Complete · Private and auditable",
    title: "Same confirmed transaction, two different views",
    body: "Public observers on Stellar see only opaque Pedersen commitments (0x…), while the auditor decrypts the exact cUSDC and cEURC amounts directly from the ledger transaction.",
  },
};
