// generates contracts/confi-trade/testdata/trade.json with real proofs for the Rust tests
import { mkdirSync, writeFileSync } from "node:fs";
import { StrKey } from "@stellar/stellar-sdk";
import { accountOn, buildRegistration, buildTransfer } from "../src/lib/confidential.ts";
import * as c from "../src/lib/crypto.ts";
import { closeProver } from "../src/lib/prover.ts";
import { proveTerms } from "../src/lib/trade.ts";

const contract = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n));
const [tokenA, tokenB, maker, taker] = [1, 2, 3, 4].map(contract);
const auditorSecret = 1234567n;
const auditorKey = c.mulH(auditorSecret);
const [DEPOSIT_A, DEPOSIT_B] = [10_000_000n, 10_000_000n];
const [amountA, amountB, short] = [1_000_000n, 920_000n, 820_000n];
const salt = c.randomField();
const [skMaker, skTaker] = [c.randomField(), c.randomField()];

const accounts = {
  makerA: accountOn(tokenA, maker, skMaker),
  makerB: accountOn(tokenB, maker, skMaker),
  takerA: accountOn(tokenA, taker, skTaker),
  takerB: accountOn(tokenB, taker, skTaker),
};
const legA = await buildTransfer({
  token: tokenA,
  from: accounts.makerA,
  balance: { value: DEPOSIT_A, blinding: 0n },
  recipientPvk: c.mulH(accounts.takerA.vk),
  auditorKey,
  amount: amountA,
});
const legBFor = (amount: bigint) =>
  buildTransfer({
    token: tokenB,
    from: accounts.takerB,
    balance: { value: DEPOSIT_B, blinding: 0n },
    recipientPvk: c.mulH(accounts.makerB.vk),
    auditorKey,
    amount,
  });
const legB = await legBFor(amountB);
const legBShort = await legBFor(short);
const a = { value: amountA, blinding: legA.blinding };

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const fixture = {
  token_a: tokenA,
  token_b: tokenB,
  maker,
  taker,
  auditor_key: hex(c.pointBytes(auditorKey)),
  deposit: Number(DEPOSIT_A),
  h_terms: hex(c.fieldBytes(c.hashTerms(amountA, amountB, salt))),
  register_maker_a: hex(await buildRegistration(tokenA, accounts.makerA)),
  register_maker_b: hex(await buildRegistration(tokenB, accounts.makerB)),
  register_taker_a: hex(await buildRegistration(tokenA, accounts.takerA)),
  register_taker_b: hex(await buildRegistration(tokenB, accounts.takerB)),
  leg_a: hex(legA.data),
  leg_b: hex(legB.data),
  proof: hex(await proveTerms(a, { value: amountB, blinding: legB.blinding }, salt)),
  // valid transfer + proof for a short payment (contract rejects via h_terms)
  leg_b_short: hex(legBShort.data),
  proof_short: hex(await proveTerms(a, { value: short, blinding: legBShort.blinding }, salt)),
  maker_spendable_after: hex(c.pointBytes(c.commit(legA.after.value, legA.after.blinding))),
  taker_spendable_after: hex(c.pointBytes(c.commit(legB.after.value, legB.after.blinding))),
};
await closeProver();
const dir = new URL("../../contracts/confi-trade/testdata/", import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL("trade.json", dir), JSON.stringify(fixture, null, 1) + "\n");
console.log("wrote", new URL("trade.json", dir).pathname);
