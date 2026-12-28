// tracks spendable balance openings between trades (verified against ledger commitments on read)
import { readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Address } from "@stellar/stellar-sdk";
import { view } from "./chain.ts";
import type { Balance } from "./confidential.ts";
import * as c from "./crypto.ts";
import { WEB_ROOT } from "./prover.ts";

const LOCAL_FILE = path.join(WEB_ROOT, "wallets.local.json");
const VERCEL_TMP_FILE = path.join(os.tmpdir(), "confi-trade-wallets.local.json");

export type WalletName = "maker" | "taker";
type StoredBalance = { value: string; blinding: string };
interface Stored {
  balances: Partial<Record<WalletName, StoredBalance>>;
  makerAfter: Record<string, StoredBalance>;
}

const encode = (b: Balance): StoredBalance => ({ value: String(b.value), blinding: String(b.blinding) });
const decode = (b: StoredBalance): Balance => ({ value: BigInt(b.value), blinding: BigInt(b.blinding) });


function kvConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  if (!url || !token) return undefined;
  const key = `confi-trade:wallets:${process.env.CONFI_TRADE_ID ?? "default"}`;
  return { url: url.replace(/\/$/, ""), token, key };
}

function seedFromEnv(): Stored | undefined {
  const raw = process.env.CONFI_WALLETS_JSON;
  if (!raw) return undefined;
  return JSON.parse(raw) as Stored;
}

async function kvCommand(args: string[]): Promise<unknown> {
  const kv = kvConfig()!;
  const res = await fetch(kv.url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${kv.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`Wallet store request failed (HTTP ${res.status})`);
  const data = (await res.json()) as { result?: unknown; error?: string };
  if (data.error) throw new Error(`Wallet store error: ${data.error}`);
  return data.result;
}


async function load(): Promise<Stored> {
  const kv = kvConfig();
  if (kv) {
    const raw = await kvCommand(["GET", kv.key]);
    if (typeof raw === "string") return JSON.parse(raw) as Stored;
    const seeded = seedFromEnv();
    if (seeded) {
      await save(seeded);
      return seeded;
    }
    throw new Error("No saved wallets in KV. Set CONFI_WALLETS_JSON to seed the demo.");
  }

  // vercel /var/task is read-only so use /tmp when no KV is configured
  const file = process.env.VERCEL ? VERCEL_TMP_FILE : LOCAL_FILE;
  try {
    return JSON.parse(await readFile(file, "utf8")) as Stored;
  } catch {
    const seeded = seedFromEnv();
    if (seeded) {
      await save(seeded);
      return seeded;
    }
    throw new Error(
      process.env.VERCEL
        ? "No saved wallets. Set CONFI_WALLETS_JSON (or Upstash KV) in Vercel env vars."
        : 'No saved wallets. Run "npm run setup" first.',
    );
  }
}

async function save(s: Stored): Promise<void> {
  const payload = JSON.stringify(s, null, 2) + "\n";
  const kv = kvConfig();
  if (kv) {
    await kvCommand(["SET", kv.key, payload]);
    return;
  }
  const file = process.env.VERCEL ? VERCEL_TMP_FILE : LOCAL_FILE;
  await writeFile(file, payload, { mode: 0o600 });
}

export const accountOnLedger = (token: string, address: string) =>
  view(token, "confidential_balance", new Address(address).toScVal());

export async function loadBalance(who: WalletName, token: string, address: string): Promise<Balance> {
  const stored = (await load()).balances[who];
  const { spendable_commitment } = await accountOnLedger(token, address);
  const balance = stored && decode(stored);
  if (!balance || !c.commit(balance.value, balance.blinding).equals(c.pointFromBytes(spendable_commitment))) {
    throw new Error(`The ${who}'s saved balance does not match the ledger. Run "npm run setup" again.`);
  }
  return balance;
}

export async function readBalances(tokenA: string, maker: string, tokenB: string, taker: string) {
  const [m, t] = await Promise.all([
    loadBalance("maker", tokenA, maker),
    loadBalance("taker", tokenB, taker),
  ]);
  return { maker: m.value, taker: t.value };
}


export const createWallets = (maker: Balance, taker: Balance) =>
  save({ balances: { maker: encode(maker), taker: encode(taker) }, makerAfter: {} });

export async function recordOffer(offerId: string, makerAfter: Balance) {
  const s = await load();
  s.makerAfter[offerId] = encode(makerAfter);
  await save(s);
}

export async function clearOffer(offerId: string) {
  const s = await load();
  if (offerId in s.makerAfter) {
    delete s.makerAfter[offerId];
    await save(s);
  }
}

export async function recordSettlement(offerId: string, takerAfter: Balance) {
  const s = await load();
  const makerAfter = s.makerAfter[offerId];
  if (!makerAfter) {
    throw new Error(`Missing stored maker balance for offer ${offerId}; refusing to overwrite wallet state.`);
  }
  s.balances = { maker: makerAfter, taker: encode(takerAfter) };
  s.makerAfter = {};
  await save(s);
}
