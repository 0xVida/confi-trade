# Checking ConfiTrade in five minutes

## On the ledger

Network: Stellar testnet. Contract: [`CDEXRYI4TV5K7YAEIR2X4BEY36RN2I5S76GJ3GILRPKI3LRJCWEFF3CE`](https://stellar.expert/explorer/testnet/contract/CDEXRYI4TV5K7YAEIR2X4BEY36RN2I5S76GJ3GILRPKI3LRJCWEFF3CE)

| What happened | Transaction |
|---|---|
| ConfiTrade deployed | `2c248aa1fab69722f92353cd335df1099df60e39d160617e60c19500510b844c` |
| Quote posted, 50,000 USDC against a request for 100,000 | `e594b4b52c07cce12d70ba44837ce256d077cb60cd36b3c0dc207aea759c7b4d` |
| Both legs settled | `e58d5d445266d3730562aadc2af31acd3ce8539b2cabd9a5e23b521ddddec5f1` |
| Quote cancelled | `14dae56be0e7690747ed4fc47b6b738da008c409d919ca59c94da60441048f79` |

Open the settlement in an explorer. It shows two `confidential_transfer` calls and no amounts. Refused settlements have no transaction, because they fail in simulation.

## In the browser

Requires Node.js >= 22.6. `cd web && npm install && npm run demo`, then http://localhost:3000.

1. **Ask for a quote** for 100,000 cUSDC. The seller's side opens it. The sealed text is shown at the bottom.
2. **Change Sells to 50,000 and For to 46,000, then Send quote.** The buyer's side opens it and checks it against the ledger.
3. **Test underpay (41,400).** The contract refuses with `TermsNotMet`. This is a valid transfer with an honest proof of the smaller amount, sent to the contract. If anything fails before the contract is asked, the page says that instead.
4. **Accept and pay.**
5. **Open with auditor's key.** The amounts are decrypted directly from the confirmed transaction on Stellar Testnet, not copied from the form.

## In the tests

`cd contracts && cargo test`. The most telling ones in `confi-trade/src/test.rs`:

- `settles_both_legs_through_the_real_token`
- `an_underpaying_taker_is_refused`, with the seller's signature already given
- `the_taker_cannot_settle_without_the_maker`

`rejects_a_negative_amount` in `circuits/dvp_match` covers a mistake that is easy to make in Noir: a cast to `u64` truncates and does not check the range.

## The deployed code

The wasm files in `web/contract` are what gets deployed. `stellar contract build` in `contracts/` (stellar-cli 30.0.1, Rust 1.97.0) should reproduce them. SHA-256 of `confi_trade.wasm`: `b07e20c1be237f5dae7e5b0d421caea1ed75914fc17ec1742ff942d26bae9b29`.
