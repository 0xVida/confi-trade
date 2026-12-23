// Grumpkin + Poseidon2 helpers matching OpenZeppelin's confidential token circuits (vectors in test/crypto.test.ts)
import { randomBytes } from "node:crypto";
import { weierstrass } from "@noble/curves/abstract/weierstrass.js";
import { permute } from "@zkpassport/poseidon2";

// BN254 scalar field order (Noir Field / Grumpkin base field)
export const R = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
// Grumpkin group order
export const Q = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;

const Grumpkin = weierstrass({
  p: R,
  n: Q,
  h: 1n,
  a: 0n,
  b: R - 17n,
  Gx: 0x083e7911d835097629f0067531fc15cafd79a89beecb39903f69572c636f4a5an,
  Gy: 0x1a7f5efaad7f315c25a918f30cc8d7333fccab7ad7c90f14de81bcc528f9935dn,
});
export type Point = InstanceType<typeof Grumpkin>;

export const G = Grumpkin.BASE;
export const H = Grumpkin.fromAffine({
  x: 0x054aa86a73cb8a34525e5bbed6e43ba1198e860f5f3950268f71df4591bde402n,
  y: 0x209dcfbf2cfb57f9f6046f44d71ac6faf87254afc7407c04eb621a6287cac126n,
});

const TAG = {
  address: 1n,
  viewingKey: 2n,
  spendBlinding: 4n,
  transferBlinding: 5n,
  transferAmount: 6n,
  encryptedBalance: 7n,
  auditorSender: 11n,
  auditorRecipient: 12n,
  ecdh: 13n,
};
// ASCII "DVP1", matches DVP_TERMS in circuits/dvp_match
const DVP_TERMS = 0x44565031n;

export const mod = (v: bigint, m = R) => ((v % m) + m) % m;

// rate-3 Poseidon2 sponge with input length in capacity slot
export function poseidon(...inputs: bigint[]): bigint {
  let state = [0n, 0n, 0n, BigInt(inputs.length) << 64n];
  for (let i = 0; i < inputs.length; i += 3) {
    inputs.slice(i, i + 3).forEach((v, j) => (state[j] = mod(state[j] + v)));
    state = permute(state);
  }
  return state[0];
}

const multiply = (p: Point, k: bigint) => (mod(k, Q) === 0n ? Grumpkin.ZERO : p.multiply(mod(k, Q)));
export const mulH = (k: bigint) => multiply(H, k);
export const commit = (value: bigint, blinding: bigint) => multiply(G, value).add(mulH(blinding));

export function ecdh(secret: bigint, point: Point): bigint {
  const { x, y } = multiply(point, secret).toAffine();
  return poseidon(TAG.ecdh, x, y);
}

export const viewingKey = (sk: bigint, tokenField: bigint) => poseidon(TAG.viewingKey, sk, tokenField);
export const spendBlinding = (vk: bigint, sigma: bigint) => poseidon(TAG.spendBlinding, vk, sigma);
export const transferBlinding = (s: bigint, sigma: bigint) => poseidon(TAG.transferBlinding, s, sigma);
export const amountMask = (s: bigint, sigma: bigint) => poseidon(TAG.transferAmount, s, sigma);
export const balanceMask = (vk: bigint, sigma: bigint) => poseidon(TAG.encryptedBalance, vk, sigma);

// auditor ciphertext masks (3 lanes for sender, 2 for recipient)
export function auditorMasks(side: "sender" | "recipient", s: bigint, sigma: bigint): bigint[] {
  const tag = side === "sender" ? TAG.auditorSender : TAG.auditorRecipient;
  return permute([tag, s, sigma, 3n << 64n]).slice(0, side === "sender" ? 3 : 2);
}

// hash a 56-char strkey into a field element
export function addressToField(strkey: string): bigint {
  const bytes = new TextEncoder().encode(strkey);
  if (bytes.length !== 56) throw new Error(`Not an account or contract address: ${strkey}`);
  const littleEndian = (b: Uint8Array) => b.reduceRight((acc, v) => (acc << 8n) | BigInt(v), 0n);
  return poseidon(TAG.address, littleEndian(bytes.slice(0, 28)), littleEndian(bytes.slice(28)));
}

export const hashTerms = (amountA: bigint, amountB: bigint, salt: bigint) =>
  poseidon(DVP_TERMS, amountA, amountB, salt);

export function randomField(): bigint {
  for (;;) {
    const v = BigInt(`0x${randomBytes(32).toString("hex")}`) >> 2n;
    if (v !== 0n && v < R) return v;
  }
}

export const toHex = (v: bigint) => `0x${v.toString(16).padStart(64, "0")}`;
export const fieldBytes = (v: bigint) => Buffer.from(v.toString(16).padStart(64, "0"), "hex");
export const bytesToField = (b: Uint8Array) => BigInt(`0x${Buffer.from(b).toString("hex")}`);

// big-endian x || y (64 zero bytes for identity, matching the contracts)
export function pointBytes(p: Point): Buffer {
  if (p.is0()) return Buffer.alloc(64);
  const { x, y } = p.toAffine();
  return Buffer.concat([fieldBytes(x), fieldBytes(y)]);
}

export function pointFromBytes(b: Uint8Array): Point {
  if (b.length !== 64) throw new Error("A point is 64 bytes");
  if (b.every((v) => v === 0)) return Grumpkin.ZERO;
  const p = Grumpkin.fromAffine({
    x: bytesToField(b.slice(0, 32)),
    y: bytesToField(b.slice(32)),
  });
  p.assertValidity();
  return p;
}
