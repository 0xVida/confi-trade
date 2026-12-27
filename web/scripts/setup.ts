// deploys ConfiTrade + confidential USDC/EURC demo to Stellar testnet and writes web/.env.local
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  Address,
  Asset,
  Contract,
  Keypair,
  Operation,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";
import { NETWORK, fundWithFriendbot, submit } from "../src/lib/chain.ts";
import { accountOn, buildRegistration, bytes } from "../src/lib/confidential.ts";
import * as c from "../src/lib/crypto.ts";
import { UNIT } from "../src/lib/desk.ts";
import { closeProver } from "../src/lib/prover.ts";
import { createWallets } from "../src/lib/wallets.ts";

const DEPOSIT = 50_000_000n;
const local = (p: string) => new URL(p, import.meta.url);
const envPath = local("../.env.local");
if (process.argv.includes("--if-needed") && existsSync(envPath)) process.exit(0);

const [admin, issuer, maker, taker] = Array.from({ length: 4 }, () => Keypair.random());
const auditorKey = c.randomField();
const spend = { maker: c.randomField(), taker: c.randomField() };
const txs: Record<string, string> = {};

async function step(name: string, run: () => Promise<{ hash: string; value?: unknown }>) {
  process.stdout.write(`- ${name} ... `);
  const { hash, value } = await run();
  console.log(hash);
  txs[name] = hash;
  return value;
}
const addr = (a: string) => new Address(a).toScVal();
const i128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
const vk = (name: string) => bytes(readFileSync(local(`../contract/vks/${name}.vk.bin`)));

async function upload(name: string): Promise<Buffer> {
  const wasm = readFileSync(local(`../contract/${name}.wasm`));
  const hash = await step(`upload ${name}`, () => submit(admin, [Operation.uploadContractWasm({ wasm })]));
  return Buffer.from(hash as Uint8Array);
}
const deploy = async (name: string, wasmHash: Buffer, ...constructorArgs: xdr.ScVal[]) =>
  (await step(`deploy ${name}`, () =>
    submit(admin, [
      Operation.createCustomContract({
        address: new Address(admin.publicKey()),
        salt: randomBytes(32),
        wasmHash,
        constructorArgs,
      }),
    ]),
  )) as string;

console.log("Deploying a ConfiTrade demo to Stellar testnet (about two minutes)");
for (const k of [admin, issuer, maker, taker]) await fundWithFriendbot(k.publicKey());

// `CircuitType` is a C-like enum: Register = 0, Withdraw = 1, Transfer = 2.
const keys = xdr.ScVal.scvVec(
  [["register", 0], ["withdraw", 1], ["transfer", 2]].map(([name, id]) =>
    xdr.ScVal.scvVec([xdr.ScVal.scvU32(id as number), vk(name as string)]),
  ),
);
const verifier = await deploy("verifier", await upload("confi_verifier"), keys);
const auditor = await deploy(
  "auditor",
  await upload("confi_auditor"),
  bytes(c.pointBytes(c.mulH(auditorKey))),
);
const trade = await deploy("ConfiTrade", await upload("confi_trade"), vk("dvp_match"));
const tokenWasm = await upload("confi_token");

const tokens: Record<string, string> = {};
for (const [code, funded, name] of [["USDC", maker, "maker"], ["EURC", taker, "taker"]] as const) {
  const asset = new Asset(code, issuer.publicKey());
  const underlying = asset.contractId(NETWORK.passphrase);
  await step(`deploy test ${code}`, () =>
    submit(admin, [Operation.createStellarAssetContract({ asset })]),
  );
  await step(`fund the ${name} with test ${code}`, () =>
    submit(
      funded,
      [
        Operation.changeTrust({ asset }),
        Operation.payment({ source: issuer.publicKey(), destination: funded.publicKey(), asset, amount: String(DEPOSIT) }),
      ],
      { signers: [issuer], soroban: false },
    ),
  );
  const token = await deploy(`confidential ${code}`, tokenWasm, addr(underlying), addr(verifier), addr(auditor));
  tokens[code] = token;

  for (const [who, kp] of [["maker", maker], ["taker", taker]] as const) {
    const data = await buildRegistration(token, accountOn(token, kp.publicKey(), spend[who]));
    await step(`register the ${who} for ${code}`, () =>
      submit(kp, [
        new Contract(token).call("register", addr(kp.publicKey()), xdr.ScVal.scvU32(0), bytes(data)),
      ]),
    );
  }
  const me = addr(funded.publicKey());
  await step(`deposit ${code}`, () =>
    submit(funded, [new Contract(token).call("deposit", me, me, i128(DEPOSIT * UNIT))]),
  );
  await step(`make the ${code} spendable`, () => submit(funded, [new Contract(token).call("merge", me)]));
}

const opening = { value: DEPOSIT * UNIT, blinding: 0n };
await createWallets(opening, opening);
const env = {
  CONFI_TRADE_ID: trade,
  CONFI_USDC_ID: tokens.USDC,
  CONFI_EURC_ID: tokens.EURC,
  CONFI_MAKER: maker.publicKey(),
  CONFI_TAKER: taker.publicKey(),
  CONFI_MAKER_SECRET: maker.secret(),
  CONFI_TAKER_SECRET: taker.secret(),
  CONFI_MAKER_SPEND_KEY: c.toHex(spend.maker),
  CONFI_TAKER_SPEND_KEY: c.toHex(spend.taker),
  CONFI_AUDITOR_KEY: c.toHex(auditorKey),
};
writeFileSync(envPath, Object.entries(env).map(([k, v]) => `${k}=${v}\n`).join(""), { mode: 0o600 });
const record = {
  network: "testnet",
  contracts: { trade, confidentialUsdc: tokens.USDC, confidentialEurc: tokens.EURC, verifier, auditor },
  maker: maker.publicKey(),
  taker: taker.publicKey(),
  transactions: txs,
};
writeFileSync(local("../deployment.local.json"), JSON.stringify(record, null, 2) + "\n");
await closeProver();
console.log(`\nDone. ConfiTrade: ${trade}\nSecrets are in web/.env.local (testnet only, never commit it).`);
