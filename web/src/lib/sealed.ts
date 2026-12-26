// Sealed desk-to-desk messages using Grumpkin viewing keys:
// ephemeral ECDH -> HKDF-SHA256 -> AES-256-GCM, signed by sender's Stellar key.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import * as c from "./crypto.ts";

export type MessageKind = "request" | "quote";

export interface Envelope {
  kind: MessageKind;
  trade: string;
  from: string;
  to: string;
  ephemeral: string;
  box: string;
  signature: string;
}

const NONCE_BYTES = 12;
const TAG_BYTES = 16;
// pad plaintext to 1 KiB multiples so length doesnt leak the amount
const PAD_BYTES = 1_024;

const header = (e: Omit<Envelope, "box" | "signature">) =>
  Buffer.from(JSON.stringify(["CONFITRADE-V1", e.kind, e.trade, e.from, e.to, e.ephemeral]));

const deriveKey = (shared: bigint, context: Buffer) =>
  Buffer.from(hkdfSync("sha256", c.fieldBytes(shared), Buffer.alloc(0), context, 32));

export const messageId = (e: Omit<Envelope, "signature">) =>
  createHash("sha256").update(header(e)).update(Buffer.from(e.box, "base64")).digest("hex");

export function seal(
  route: { kind: MessageKind; trade: string; to: string },
  recipientPvk: c.Point,
  sender: Keypair,
  message: unknown,
): Envelope {
  const secret = c.randomField();
  const head = {
    ...route,
    from: sender.publicKey(),
    ephemeral: c.pointBytes(c.mulH(secret)).toString("hex"),
  };
  const context = header(head);
  const text = JSON.stringify(message);
  const plain = text.padEnd(Math.ceil(text.length / PAD_BYTES) * PAD_BYTES);

  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(c.ecdh(secret, recipientPvk), context), nonce);
  cipher.setAAD(context);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const box = Buffer.concat([nonce, body, cipher.getAuthTag()]).toString("base64");
  const unsigned = { ...head, box };
  const signature = Buffer.from(sender.sign(Buffer.from(messageId(unsigned), "hex"))).toString("base64");
  return { ...unsigned, signature };
}

// verify routing + sender signature and decrypt
export function open<T>(
  e: Envelope,
  expected: { kind: MessageKind; trade: string; from: string; to: string },
  viewingKey: bigint,
): T {
  const routed = (Object.keys(expected) as (keyof typeof expected)[]).every((k) => e[k] === expected[k]);
  if (!routed) throw new Error("This message is not for this desk");
  const signed = Keypair.fromPublicKey(e.from).verify(
    Buffer.from(messageId(e), "hex"),
    Buffer.from(e.signature, "base64"),
  );
  if (!signed) throw new Error("This message was not signed by its sender");

  const context = header(e);
  const shared = c.ecdh(viewingKey, c.pointFromBytes(Buffer.from(e.ephemeral, "hex")));
  const box = Buffer.from(e.box, "base64");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    deriveKey(shared, context),
    box.subarray(0, NONCE_BYTES),
    { authTagLength: TAG_BYTES },
  );
  decipher.setAAD(context);
  decipher.setAuthTag(box.subarray(-TAG_BYTES));
  try {
    const body = box.subarray(NONCE_BYTES, -TAG_BYTES);
    return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8"));
  } catch {
    throw new Error("This key cannot open the message");
  }
}
