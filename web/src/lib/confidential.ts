import { scValToNative, xdr } from "@stellar/stellar-sdk";
import * as c from "./crypto.ts";
import { prove } from "./prover.ts";

export interface Account {
  address: string;
  sk: bigint;
  vk: bigint;
}

export interface Balance {
  value: bigint;
  blinding: bigint; // mod Q
}

export function accountOn(token: string, address: string, sk: bigint): Account {
  return { address, sk, vk: c.viewingKey(sk, c.addressToField(token)) };
}

// soroban scvMap keys must be sorted
export function struct(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((k) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: fields[k] })),
  );
}
export const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(b));

function encodeData(payload: Record<string, Uint8Array>, proof: Uint8Array): Buffer {
  const fields = Object.fromEntries(Object.entries(payload).map(([k, v]) => [k, bytes(v)]));
  return Buffer.from(struct({ payload: struct(fields), proof: bytes(proof) }).toXDR());
}

const xy = (name: string, p: c.Point) => {
  const { x, y } = p.toAffine();
  return { [`${name}_x`]: x, [`${name}_y`]: y };
};

export async function buildRegistration(token: string, account: Account): Promise<Buffer> {
  const y = c.mulH(account.sk);
  const pvk = c.mulH(account.vk);
  const proof = await prove("register", {
    sk: account.sk,
    ...xy("y", y),
    ...xy("pvk", pvk),
    addr_f: c.addressToField(token),
    _acct_f: c.addressToField(account.address),
  });
  return encodeData({ y: c.pointBytes(y), pvk: c.pointBytes(pvk) }, proof);
}


export interface BuiltTransfer {
  data: Buffer;
  blinding: bigint;
  after: Balance;
}

export async function buildTransfer(args: {
  token: string;
  from: Account;
  balance: Balance;
  recipientPvk: c.Point;
  auditorKey: c.Point;
  amount: bigint;
}): Promise<BuiltTransfer> {
  const { from, balance, amount, auditorKey } = args;
  if (amount <= 0n || amount > balance.value) throw new Error("Not enough confidential balance");
  // fresh per proof so encryption masks are never reused
  const sigma = c.randomField();
  const ephemeral = c.randomField();

  const shared = c.ecdh(ephemeral, args.recipientPvk);
  const blinding = c.transferBlinding(shared, sigma);
  const after = { value: balance.value - amount, blinding: c.spendBlinding(from.vk, sigma) };
  const auditorShared = c.ecdh(ephemeral, auditorKey);
  const forRecipientAuditor = c.auditorMasks("recipient", auditorShared, sigma);
  const forSenderAuditor = c.auditorMasks("sender", auditorShared, sigma);

  const points = {
    c_spend_new: c.commit(after.value, after.blinding),
    c_transfer: c.commit(amount, blinding),
    r_e_point: c.mulH(ephemeral),
  };
  const scalars = {
    v_tilde: c.mod(amount + c.amountMask(shared, sigma)),
    b_tilde: c.mod(after.value + c.balanceMask(from.vk, sigma)),
    sigma,
    v_tilde_aud_r: c.mod(amount + forRecipientAuditor[0]),
    r_tilde_aud_r: c.mod(blinding + forRecipientAuditor[1]),
    v_tilde_aud_s: c.mod(amount + forSenderAuditor[0]),
    b_tilde_aud_s: c.mod(after.value + forSenderAuditor[1]),
    r_tilde_aud_s: c.mod(after.blinding + forSenderAuditor[2]),
  };
  const proof = await prove("transfer", {
    sk: from.sk,
    v: balance.value,
    r_lo: balance.blinding & ((1n << 128n) - 1n),
    r_hi: balance.blinding >> 128n,
    v_transfer: amount,
    r_e: ephemeral,
    ...xy("c_spend", c.commit(balance.value, balance.blinding)),
    ...xy("y", c.mulH(from.sk)),
    ...xy("pvk_b", args.recipientPvk),
    addr_f: c.addressToField(args.token),
    ...xy("k_aud_r", auditorKey),
    ...xy("k_aud_s", auditorKey),
    ...xy("c_spend_new", points.c_spend_new),
    ...xy("c_transfer", points.c_transfer),
    ...xy("r_e", points.r_e_point),
    ...scalars,
  });

  const payload = {
    ...Object.fromEntries(Object.entries(points).map(([k, v]) => [k, c.pointBytes(v)])),
    ...Object.fromEntries(Object.entries(scalars).map(([k, v]) => [k, c.fieldBytes(v)])),
  };
  return { data: encodeData(payload, proof), blinding, after };
}


export function decodeTransfer(data: Uint8Array): Record<string, Uint8Array> {
  const decoded = scValToNative(xdr.ScVal.fromXDR(Buffer.from(data)));
  if (!decoded?.payload?.c_transfer) throw new Error("Not a confidential transfer");
  return decoded.payload;
}

function open(p: Record<string, Uint8Array>, value: bigint, blinding: bigint) {
  if (!c.commit(value, blinding).equals(c.pointFromBytes(p.c_transfer))) {
    throw new Error("This key cannot decrypt the transfer");
  }
  return { value, blinding };
}

export function openAsRecipient(data: Uint8Array, vk: bigint) {
  const p = decodeTransfer(data);
  const sigma = c.bytesToField(p.sigma);
  const shared = c.ecdh(vk, c.pointFromBytes(p.r_e_point));
  const value = c.mod(c.bytesToField(p.v_tilde) - c.amountMask(shared, sigma));
  return open(p, value, c.transferBlinding(shared, sigma));
}

export function openAsAuditor(data: Uint8Array, auditorSecret: bigint) {
  const p = decodeTransfer(data);
  const sigma = c.bytesToField(p.sigma);
  const shared = c.ecdh(auditorSecret, c.pointFromBytes(p.r_e_point));
  const masks = c.auditorMasks("recipient", shared, sigma);
  const value = c.mod(c.bytesToField(p.v_tilde_aud_r) - masks[0]);
  return open(p, value, c.mod(c.bytesToField(p.r_tilde_aud_r) - masks[1]));
}
