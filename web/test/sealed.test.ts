import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import * as c from "../src/lib/crypto.ts";
import { messageId, open, seal, type Envelope } from "../src/lib/sealed.ts";

const trade = StrKey.encodeContract(Buffer.alloc(32, 1));
const [buyer, seller, stranger] = [Keypair.random(), Keypair.random(), Keypair.random()];
const [sellerVk, strangerVk] = [c.randomField(), c.randomField()];
const route = { kind: "request" as const, trade, to: seller.publicKey() };
const expected = { ...route, from: buyer.publicKey() };
const make = (message: unknown = { amount: "50000" }) => seal(route, c.mulH(sellerVk), buyer, message);
/** Signs a changed envelope again, as its sender could. */
const resign = (e: Envelope, by: Keypair): Envelope => ({
  ...e,
  signature: Buffer.from(by.sign(Buffer.from(messageId(e), "hex"))).toString("base64"),
});

test("the recipient can open a message", () => {
  assert.deepEqual(open(make(), expected, sellerVk), { amount: "50000" });
});

test("nobody else can", () => {
  assert.throws(() => open(make(), expected, strangerVk), /cannot open/);
});

test("the amount does not show in the envelope or its size", () => {
  const [small, large] = [make({ amount: "1" }), make({ amount: "999999999" })];
  assert.equal(small.box.length, large.box.length);
  assert.ok(!Buffer.from(large.box, "base64").includes("999999999"));
  assert.notEqual(make().box, make().box);
});

test("changed or re-addressed messages are refused", () => {
  const e = make();
  const bytes = Buffer.from(e.box, "base64");
  bytes[40] ^= 1;
  const changed = { ...e, box: bytes.toString("base64") };
  assert.throws(() => open(changed, expected, sellerVk), /not signed/);
  assert.throws(() => open(resign(changed, buyer), expected, sellerVk), /cannot open/);
  assert.throws(() => open({ ...e, kind: "quote" }, expected, sellerVk), /not for this desk/);
});

test("a stranger cannot pose as the buyer", () => {
  const forged = seal(route, c.mulH(sellerVk), stranger, { amount: "1" });
  assert.throws(() => open(forged, expected, sellerVk), /not for this desk/);
  assert.throws(() => open({ ...forged, from: buyer.publicKey() }, expected, sellerVk), /not signed/);
});
