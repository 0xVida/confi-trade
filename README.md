# ConfiTrade

Live demo: [confi-trade.vercel.app](https://confi-trade.vercel.app) · Demo video: [Watch on Google Drive](https://drive.google.com/file/d/1nQDtfILJ0emZ5l2IDTIPbAqfo2eRZC76/view)

Atomic Delivery-vs-Payment (DvP) swaps on top of OpenZeppelin `stellar-confidential` (`v0.8.0`) on Stellar Protocol 30.

OpenZeppelin's confidential tokens hide transfer amounts with Pedersen commitments, but they only move one asset at a time. ConfiTrade pairs two confidential legs (`cUSDC` and `cEURC`) into a single Soroban transaction using a Noir UltraHonk proof (`dvp_match`) so either both legs settle at the agreed quote or neither moves. No plaintext amounts hit the ledger, and an auditor with the right viewing key can still decrypt settled trades directly from the confirmed transaction.

## Testnet deployment (Protocol 30)

| Contract / Account | Address | Explorer |
| :--- | :--- | :--- |
| ConfiTrade | `CDEXRYI4TV5K7YAEIR2X4BEY36RN2I5S76GJ3GILRPKI3LRJCWEFF3CE` | [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CDEXRYI4TV5K7YAEIR2X4BEY36RN2I5S76GJ3GILRPKI3LRJCWEFF3CE) |
| cUSDC (`ConfiToken`) | `CCYAKD6YIQYFKNRFOFDGRUQFRKGTVS67SSVJDDJX6UTBOZ2WO6GPBXR7` | [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CCYAKD6YIQYFKNRFOFDGRUQFRKGTVS67SSVJDDJX6UTBOZ2WO6GPBXR7) |
| cEURC (`ConfiToken`) | `CCK2RX626LRK5ZEV6RAMFCXHTNHLSR3ZAJOYSRA5HO6UAMATB4G245RC` | [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CCK2RX626LRK5ZEV6RAMFCXHTNHLSR3ZAJOYSRA5HO6UAMATB4G245RC) |
| Demo Maker | `GBW3YUKKTKP3MDFTTLGKP4ONWXD7NKWYAJBROPLKV6QETC3FDCNNJERT` | Pre-funded testnet account |
| Demo Taker | `GALV7TJH6FBJLLZ3VNHKCBJJFF2NNK2BFM3Q53C6VTCI2QELYC7B6TIP` | Pre-funded testnet account |

Verified testnet transactions:
- Deploy: [`2c248aa1fab69722f92353cd335df1099df60e39d160617e60c19500510b844c`](https://stellar.expert/explorer/testnet/tx/2c248aa1fab69722f92353cd335df1099df60e39d160617e60c19500510b844c)
- Quote posted (50,000 cUSDC against a 100,000 request): [`e594b4b52c07cce12d70ba44837ce256d077cb60cd36b3c0dc207aea759c7b4d`](https://stellar.expert/explorer/testnet/tx/e594b4b52c07cce12d70ba44837ce256d077cb60cd36b3c0dc207aea759c7b4d)
- Atomic settlement (both legs in 1 tx): [`e58d5d445266d3730562aadc2af31acd3ce8539b2cabd9a5e23b521ddddec5f1`](https://stellar.expert/explorer/testnet/tx/e58d5d445266d3730562aadc2af31acd3ce8539b2cabd9a5e23b521ddddec5f1)
- Quote cancelled: [`14dae56be0e7690747ed4fc47b6b738da008c409d919ca59c94da60441048f79`](https://stellar.expert/explorer/testnet/tx/14dae56be0e7690747ed4fc47b6b738da008c409d919ca59c94da60441048f79)

See [REVIEWERS.md](./REVIEWERS.md) for a 5-minute verification walkthrough and the `confi_trade.wasm` SHA-256.

## How it works

```mermaid
sequenceDiagram
    actor Buyer as Taker (cEURC)
    actor Seller as Maker (cUSDC)
    participant Prover as Noir / bb.js UltraHonk
    participant DvP as ConfiTrade
    participant Tokens as cUSDC & cEURC

    Buyer-->>Seller: Sealed RFQ request (off-chain relay)
    Seller->>Prover: Build confidential leg_a, compute H_terms = Poseidon2(v_a, v_b, salt)
    Seller->>DvP: create_offer(Offer{..., leg_a_hash, h_terms, expiry})
    Seller-->>Buyer: Sealed quote (offer_id, v_a, v_b, salt, leg_a, maker_auth)

    Buyer->>Prover: Decrypt leg_a, build leg_b, prove dvp_match
    Buyer->>DvP: settle(offer_id, leg_a, leg_b, proof)
    DvP->>DvP: Verify leg_a_hash and UltraHonk proof against (C_A, C_B, H_terms)
    DvP->>Tokens: confidential_transfer(Maker->Taker, leg_a) and (Taker->Maker, leg_b)
```

1. **Sealed RFQ:** The buyer encrypts their requested size to the seller's Grumpkin viewing key and sends it through an off-chain relay (or optionally posts the ciphertext on-chain to avoid a relay).
2. **Offline seller:** The seller posts `Offer { maker, taker, token_a, token_b, leg_a_hash, h_terms, expiry }` on Stellar and pre-authorizes only `(offer_id, sha256(leg_a))` plus leg A's transfer. Once quoted, the seller can go offline.
3. **Atomic settlement:** The buyer builds leg B, proves `dvp_match` (both commitments open to positive 64-bit amounts matching `h_terms`), and calls `settle()`. If the buyer tries to underpay with an otherwise valid transfer and proof, `ConfiTrade` rejects with `TermsNotMet` and nothing moves.
4. **Compliance audit:** Anyone reading Stellar sees only opaque Pedersen commitments (`0x...`). An auditor with the auditor viewing key can fetch the confirmed settlement tx and decrypt both leg amounts.

## Run locally

Requires Node.js `>= 22.6`.

```bash
cd web
npm install
npm run demo
```

Open `http://localhost:3000`. `npm run demo` deploys a fresh testnet setup into `web/.env.local` if one does not exist yet.

## Deploy on Vercel

- Set **Root Directory** to `web`.
- Add the server-side env vars listed in `web/.env.example`:
  - `CONFI_TRADE_ID`, `CONFI_USDC_ID`, `CONFI_EURC_ID`, `CONFI_MAKER`, `CONFI_MAKER_SECRET`, `CONFI_MAKER_SPEND_KEY`, `CONFI_TAKER`, `CONFI_TAKER_SECRET`, `CONFI_TAKER_SPEND_KEY`, `CONFI_AUDITOR_KEY` and `CONFI_WALLETS_JSON` (the JSON from `web/wallets.local.json` after `npm run setup`).
  - Optional (recommended for multi-instance persistence): `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (or Vercel KV `KV_REST_API_URL` / `KV_REST_API_TOKEN`). Without KV, Vercel uses `/tmp` seeded from `CONFI_WALLETS_JSON`.
- Proving runs in JS/WASM (`@noir-lang/noir_js` + `@aztec/bb.js`), with circuits and CRS traced via `next.config.ts` and `maxDuration = 60` in `src/app/api/desk/route.ts`. No Docker or native binaries needed.

## Tests

```bash
# Noir circuit tests (7 tests)
cd circuits/dvp_match && nargo test

# Soroban contract + adversarial tests (19 tests)
cd contracts && cargo test

# Web unit tests & typecheck (17 tests)
cd web && npm test && npm run typecheck

# Live end-to-end testnet swap (quote, underpay refusal, settle, audit, cancel)
cd web && npm run smoke
```

## Notes, limits and what is next

- **Demo wallets and test tokens:** The demo server holds pre-funded testnet keys for both desks so reviewers can click through without Freighter or faucet hunting. `cUSDC` and `cEURC` wrap test-issued SAC assets using OpenZeppelin's unmodified `ConfidentialToken` (`v0.8.0`), not official Circle tokens. ConfiTrade itself works with any OpenZeppelin `stellar-confidential` token (RWA issuers, private credit or regional stablecoins) on Protocol 30.
- **Non-ZK UltraHonk:** `ultrahonk_soroban_verifier` (`v0.1.1`) currently implements non-ZK `UltraKeccakFlavor` rather than `UltraZKFlavor`. Following OpenZeppelin `stellar-confidential`, `dvp_match` wraps Grumpkin generators `G` and `H` with `as_witness` + `multi_scalar_mul` + `assert_is` to avoid fixed-base plookup leakage. Only `C_A`, `C_B` and `H_terms` appear on-chain while trade amounts and blindings stay hidden. Formal witness blinding (`--zk`) can be turned on once `rs-soroban-ultrahonk` supports `UltraZKFlavor`.
- **What is public on-chain:** `maker`, `taker`, `token_a`, `token_b` and `expiry` are public on `Offer`. ConfiTrade hides trade sizes and execution prices while keeping KYC/allowlist checks intact, not counterparty anonymity.
- **RFQ model and OZ account mechanics:** Quotes follow bilateral OTC RFQ (short expiries and maker cancellation, not an anonymous AMM). Because OZ `ConfidentialToken` binds each transfer proof to the sender's current `spendable_commitment`, settling one quote voids other open quotes from that same account on the same asset (production desks serialize per asset or shard across sub-accounts), and received funds land in `receiving_commitment` until the recipient calls `merge()`. The demo's single auditor key can be replaced with threshold/MPC decryption (e.g. 2-of-3 across compliance, regulator and custodian).
- **Next milestone (partial fills):** Extend `dvp_match` with range-checked partial fills (`fill_a <= remaining_a`, homomorphic `C_remaining' = C_remaining - C_fill_a` updates and fixed-rate checks) so makers can take partial fills while offline.
