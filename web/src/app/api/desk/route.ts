import { NextResponse } from "next/server";
import { CallRejected } from "../../../lib/chain.ts";
import * as desk from "../../../lib/desk.ts";
import { loadDeployment } from "../../../lib/env.ts";
import { messageId, type Envelope } from "../../../lib/sealed.ts";
import { TRADE_ERRORS } from "../../../lib/trade.ts";
import { readBalances } from "../../../lib/wallets.ts";

export const maxDuration = 60; // vercel hobby max

export type DeskRequest =
  | { step: "deployment" }
  | { step: "balances" }
  | { step: "request"; amountA: string }
  | { step: "quote"; request: Envelope; amountA: string; amountB: string }
  | { step: "settle"; quote: Envelope; requestId: string; pay: string }
  | { step: "audit"; hash: string }
  | { step: "cancel"; offerId: string };

class BadInput extends Error {}

// keep writes ordered so two clicks dont race on spendable commitments
let writeQueue: Promise<unknown> = Promise.resolve();
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeQueue.then(fn, fn);
  writeQueue = next.catch(() => {});
  return next;
}

function isEnvelope(value: unknown): value is Envelope {
  if (!value || typeof value !== "object") return false;
  const e = value as Record<string, unknown>;
  return typeof e.ephemeral === "string" && typeof e.box === "string" && typeof e.signature === "string";
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new BadInput(`Missing or invalid ${field}.`);
  return value;
}


function units(text: unknown): bigint {
  if (typeof text !== "string" || !/^\d{1,9}$/.test(text) || BigInt(text) === 0n) {
    throw new BadInput("Enter a whole number of tokens between 1 and 999,999,999.");
  }
  return BigInt(text) * desk.UNIT;
}

const whole = (units: string) => String(BigInt(units) / desk.UNIT);

async function run(raw: unknown) {
  if (!raw || typeof raw !== "object" || typeof (raw as { step?: unknown }).step !== "string") {
    throw new BadInput("Missing or invalid step.");
  }
  const r = raw as Record<string, unknown>;
  switch (r.step) {
    case "deployment":
      return loadDeployment();
    case "balances": {
      const d = loadDeployment();
      const b = await readBalances(d.tokenA, d.maker, d.tokenB, d.taker);
      return { maker: whole(String(b.maker)), taker: whole(String(b.taker)) };
    }
    case "request": {
      const envelope = await desk.requestQuote(units(r.amountA));
      const { amountA } = desk.readRequest(envelope);
      return { envelope, requestId: messageId(envelope), amountA: whole(amountA) };
    }
    case "quote": {
      if (!isEnvelope(r.request)) throw new BadInput("Missing or invalid request envelope.");
      const reqEnv = r.request;
      const a = units(r.amountA);
      const b = units(r.amountB);
      return serialized(async () => {
        const sent = await desk.sendQuote(reqEnv, a, b);
        const { quote, expiry } = await desk.readQuote(sent.envelope, messageId(reqEnv));
        return { ...sent, amountA: whole(quote.amountA), amountB: whole(quote.amountB), expiry };
      });
    }
    case "settle": {
      if (!isEnvelope(r.quote)) throw new BadInput("Missing or invalid quote envelope.");
      const quoteEnv = r.quote;
      const requestId = requireString(r.requestId, "requestId");
      const pay = units(r.pay);
      return serialized(async () => {
        const settled = await desk.settle(quoteEnv, requestId, pay);
        return { ...settled, ...(await desk.publicView(settled.hash)) };
      });
    }
    case "audit": {
      const hash = requireString(r.hash, "hash");
      const { amountA, amountB } = await desk.audit(hash);
      return { amountA: whole(amountA), amountB: whole(amountB) };
    }
    case "cancel": {
      const offerId = requireString(r.offerId, "offerId");
      if (!/^\d+$/.test(offerId)) throw new BadInput("Invalid offerId.");
      return serialized(async () => ({ hash: (await desk.cancel(offerId)).hash }));
    }
    default:
      throw new BadInput(`Unknown step: ${r.step}`);
  }
}

export async function POST(req: Request) {
  try {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      throw new BadInput("Request body must be valid JSON.");
    }
    return NextResponse.json(await run(body));
  } catch (e) {
    if (e instanceof BadInput) {
      return NextResponse.json({ error: e.message }, { status: 400 });
    }
    // only mark as refused when the contract itself rejected it
    const refused = e instanceof CallRejected && e.code ? TRADE_ERRORS[e.code] : undefined;
    return NextResponse.json({ error: (e as Error).message, refused }, { status: refused ? 409 : 500 });
  }
}
