import {
  Account,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";

export const NETWORK = {
  passphrase: Networks.TESTNET as string,
  rpcUrl: process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org",
  horizonUrl: "https://horizon-testnet.stellar.org",
  friendbotUrl: "https://friendbot.stellar.org",
};

export const server = new rpc.Server(NETWORK.rpcUrl);

export class CallRejected extends Error {
  code?: number;
  crypto: boolean;
  constructor(raw: string) {
    super(raw.split("\n")[0]);
    this.name = "CallRejected";
    const code = raw.match(/Error\(Contract, #(\d+)\)/);
    this.code = code ? Number(code[1]) : undefined;
    this.crypto = raw.includes("Error(Crypto");
  }
}

const RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000];

// retry backoff for busy public testnet rpc
export async function withRetry<T>(run: () => Promise<T>): Promise<T> {
  for (const delay of RETRY_DELAYS_MS) {
    try {
      return await run();
    } catch (e) {
      const { code, message = "" } = e as { code?: number; message?: string };
      const busy = code === -32004 || /queue full|retry later|status code (429|50[234])/i.test(message);
      if (!busy) throw e;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  return run();
}

async function simulate(tx: Transaction) {
  const sim = await withRetry(() => server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(sim)) throw new CallRejected(sim.error);
  return sim;
}

async function send(tx: Transaction) {
  return withRetry(async () => {
    const sent = await server.sendTransaction(tx);
    if (sent.status === "TRY_AGAIN_LATER") throw new Error("The network is busy; retry later");
    return sent;
  });
}

export const latestLedger = () => withRetry(() => server.getLatestLedger());

const POLL_MS = 1_000;
const POLL_ATTEMPTS = 45;

async function confirm(hash: string) {
  for (let i = 0; i < POLL_ATTEMPTS; i++) {
    const res = await withRetry(() => server.getTransaction(hash));
    if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) return res;
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new CallRejected(`Transaction ${hash} failed on the ledger`);
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  throw new Error(`Transaction ${hash} was not confirmed in time`);
}


export async function submit(
  source: Keypair,
  operations: xdr.Operation[],
  { signers = [] as Keypair[], soroban = true } = {},
) {
  const account = await withRetry(() => server.getAccount(source.publicKey()));
  const builder = new TransactionBuilder(account, {
    fee: String(Number(BASE_FEE) * 100),
    networkPassphrase: NETWORK.passphrase,
  }).setTimeout(60);
  for (const op of operations) builder.addOperation(op);
  let tx = builder.build();

  if (soroban) tx = rpc.assembleTransaction(tx, await simulate(tx)).build();
  tx.sign(source, ...signers);
  const sent = await send(tx);
  if (sent.status !== "PENDING" && sent.status !== "DUPLICATE") {
    throw new CallRejected(`Rejected by the network: ${sendErrorName(sent)}`);
  }
  const result = await confirm(sent.hash);
  return {
    hash: sent.hash,
    value: result.returnValue ? scValToNative(result.returnValue) : undefined,
  };
}

function sendErrorName(sent: rpc.Api.SendTransactionResponse): string {
  const result = sent.errorResult as unknown as
    | { result?: { type?: string; switch?: () => { name: string } } }
    | undefined;
  const inner = result?.result;
  return inner?.type ?? inner?.switch?.().name ?? "unknown error";
}

export async function view(contractId: string, method: string, ...args: xdr.ScVal[]) {
  const nobody = new Account(Keypair.random().publicKey(), "0");
  const tx = new TransactionBuilder(nobody, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK.passphrase,
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await simulate(tx);
  return scValToNative(sim.result!.retval);
}

export async function fundWithFriendbot(publicKey: string) {
  const res = await fetch(`${NETWORK.friendbotUrl}/?addr=${publicKey}`);
  if (!res.ok) throw new Error(`Friendbot could not fund ${publicKey}: HTTP ${res.status}`);
}
