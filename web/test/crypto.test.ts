// Vectors in test/vectors are copied from OpenZeppelin stellar-contracts,
// packages/confidential/circuits/lib/testdata.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as c from "../src/lib/crypto.ts";

type Fields = Record<string, string>;
function vectors<T = string>(name: string): { inputs: Fields; output: T }[] {
  const file = new URL(`./vectors/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(file, "utf8")).vectors;
}

function check(name: string, run: (i: Record<string, bigint>) => bigint) {
  test(name, () => {
    for (const { inputs, output } of vectors(name)) {
      const numbers = Object.fromEntries(
        Object.entries(inputs).filter(([, v]) => v.startsWith("0x")).map(([k, v]) => [k, BigInt(v)]),
      );
      assert.equal(run(numbers), BigInt(output));
    }
  });
}

check("vk_from_sk", (i) => c.viewingKey(i.sk, i.wrap));
check("derive_spend_r", (i) => c.spendBlinding(i.vk, i.sigma));
check("derive_transfer_blind", (i) => c.transferBlinding(i.s, i.sigma));
check("encrypt_amount", (i) => c.mod(i.v_transfer + c.amountMask(i.s, i.sigma)));
check("encrypt_balance", (i) => c.mod(i.v_new + c.balanceMask(i.vk, i.sigma)));
check("ecdh", (i) => c.ecdh(i.scalar, c.H));

test("commit", () => {
  for (const { inputs, output } of vectors<{ x: string; y: string }>("commit")) {
    const { x, y } = c.commit(BigInt(inputs.value), BigInt(inputs.randomness)).toAffine();
    assert.deepEqual([x, y], [BigInt(output.x), BigInt(output.y)]);
  }
});

test("sponge_squeeze_3", () => {
  for (const { inputs, output } of vectors<string[]>("sponge_squeeze_3")) {
    const masks = c.auditorMasks("sender", BigInt(inputs.s), BigInt(inputs.sigma));
    assert.deepEqual(masks, output.map(BigInt));
  }
});

test("address_to_field", () => {
  for (const { inputs, output } of vectors("address_to_field")) {
    assert.equal(c.addressToField(inputs.strkey), BigInt(output));
  }
});

test("points survive encoding, and bad points are refused", () => {
  const p = c.commit(5n, 7n);
  assert.ok(c.pointFromBytes(c.pointBytes(p)).equals(p));
  assert.ok(c.pointFromBytes(Buffer.alloc(64)).is0());
  assert.throws(() => c.pointFromBytes(Buffer.alloc(64, 1)));
});
