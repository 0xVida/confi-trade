import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { UltraHonkBackend } from "@aztec/bb.js";
import { Noir, type CompiledCircuit } from "@noir-lang/noir_js";
import { toHex } from "./crypto.ts";

export type CircuitName = "register" | "transfer" | "dvp_match";

export const WEB_ROOT = process.env.CONFI_WEB_ROOT ?? process.cwd();

function proverThreads(): number {
  const configured = Number(process.env.BB_THREADS);
  if (Number.isInteger(configured) && configured >= 1) return Math.min(4, configured);
  if (process.env.VERCEL) return 1; // lambdas choke with 4 wasm workers
  return Math.min(4, Math.max(1, os.cpus().length));
}


const loaded = new Map<CircuitName, Promise<{ noir: Noir; backend: UltraHonkBackend }>>();

function load(name: CircuitName) {
  let entry = loaded.get(name);
  if (!entry) {
    entry = readFile(path.join(WEB_ROOT, "circuits", `${name}.json`), "utf8")
      .then((json) => {
        const circuit = JSON.parse(json) as CompiledCircuit;
        const options = { threads: proverThreads(), crsPath: path.join(WEB_ROOT, "crs") };
        return { noir: new Noir(circuit), backend: new UltraHonkBackend(circuit.bytecode, options) };
      })
      .catch((err) => {
        loaded.delete(name);
        throw err;
      });
    loaded.set(name, entry);
  }
  return entry;
}

export async function prove(name: CircuitName, inputs: Record<string, bigint>): Promise<Buffer> {
  const { noir, backend } = await load(name);
  const hex = Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, toHex(v)]));
  const { witness } = await noir.execute(hex);
  // soroban verifier only supports non-zk keccak flavor right now
  const { proof } = await backend.generateProof(witness, { keccak: true });
  return Buffer.from(proof);
}


export async function closeProver() {
  for (const entry of loaded.values()) await (await entry).backend.destroy();
  loaded.clear();
}
