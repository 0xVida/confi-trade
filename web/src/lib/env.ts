// server-only env config
import { Keypair } from "@stellar/stellar-sdk";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Run "npm run setup" first.`);
  return value;
}

export interface Deployment {
  trade: string;
  tokenA: string;
  tokenB: string;
  maker: string;
  taker: string;
}

export const loadDeployment = (): Deployment => ({
  trade: required("CONFI_TRADE_ID"),
  tokenA: required("CONFI_USDC_ID"),
  tokenB: required("CONFI_EURC_ID"),
  maker: required("CONFI_MAKER"),
  taker: required("CONFI_TAKER"),
});

export interface Desk {
  keypair: Keypair;
  sk: bigint;
}

export const loadDesk = (who: "MAKER" | "TAKER"): Desk => ({
  keypair: Keypair.fromSecret(required(`CONFI_${who}_SECRET`)),
  sk: BigInt(required(`CONFI_${who}_SPEND_KEY`)),
});

export const loadAuditorSecret = () => BigInt(required("CONFI_AUDITOR_KEY"));
