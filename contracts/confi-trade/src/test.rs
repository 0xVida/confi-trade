// integration + adversarial tests against real OZ token, verifier and auditor contracts
// testdata/trade.json comes from `npm run fixture` in web/

extern crate std;

use confi_auditor::ConfiAuditor;
use confi_token::ConfiToken;
use confi_verifier::ConfiVerifier;
use soroban_sdk::{
    testutils::{Address as _, Ledger as _, MockAuth, MockAuthInvoke},
    token::StellarAssetClient,
    vec,
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, IntoVal, Vec,
};
use stellar_confidential::{verifier::CircuitType, ConfidentialTokenClient};

use crate::{ConfiTrade, ConfiTradeClient, Error, Offer};

const NOW: u64 = 1_000_000;
const DVP_VK: &[u8] = include_bytes!("../../../web/contract/vks/dvp_match.vk.bin");
const REGISTER_VK: &[u8] = include_bytes!("../../../web/contract/vks/register.vk.bin");
const TRANSFER_VK: &[u8] = include_bytes!("../../../web/contract/vks/transfer.vk.bin");

struct Fixture(serde_json::Value);

impl Fixture {
    fn bytes(&self, env: &Env, key: &str) -> Bytes {
        Bytes::from_slice(env, &hex::decode(self.0[key].as_str().unwrap()).unwrap())
    }

    fn fixed<const N: usize>(&self, env: &Env, key: &str) -> BytesN<N> {
        self.bytes(env, key).try_into().unwrap()
    }

    fn address(&self, env: &Env, key: &str) -> Address {
        Address::from_str(env, self.0[key].as_str().unwrap())
    }
}

struct Setup {
    env: Env,
    f: Fixture,
    trade: ConfiTradeClient<'static>,
    offer: Offer,
    offer_id: u64,
    leg_a: Bytes,
    leg_b: Bytes,
    proof: Bytes,
}

fn setup() -> Setup {
    let env = Env::default();
    env.cost_estimate().budget().reset_unlimited();
    env.ledger().set_timestamp(NOW);
    env.mock_all_auths_allowing_non_root_auth();
    let f = Fixture(serde_json::from_str(include_str!("../testdata/trade.json")).unwrap());

    let vks: Vec<(CircuitType, Bytes)> = vec![
        &env,
        (CircuitType::Register, Bytes::from_slice(&env, REGISTER_VK)),
        (CircuitType::Transfer, Bytes::from_slice(&env, TRANSFER_VK)),
    ];
    let verifier = env.register(ConfiVerifier, (vks,));
    let auditor = env.register(ConfiAuditor, (f.fixed::<64>(&env, "auditor_key"),));
    let maker = f.address(&env, "maker");
    let taker = f.address(&env, "taker");
    let deposit = f.0["deposit"].as_i64().unwrap() as i128;

    for (side, funded) in [("a", &maker), ("b", &taker)] {
        let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let id = f.address(&env, &std::format!("token_{side}"));
        env.register_at(&id, ConfiToken, (sac.address(), &verifier, &auditor));
        let token = ConfidentialTokenClient::new(&env, &id);
        for (name, who) in [("maker", &maker), ("taker", &taker)] {
            token.register(who, &0, &f.bytes(&env, &std::format!("register_{name}_{side}")));
        }
        StellarAssetClient::new(&env, &sac.address()).mint(funded, &deposit);
        token.deposit(funded, funded, &deposit);
        token.merge(funded);
    }

    let vk = Bytes::from_slice(&env, DVP_VK);
    let trade = ConfiTradeClient::new(&env, &env.register(ConfiTrade, (vk,)));
    let leg_a = f.bytes(&env, "leg_a");
    let offer = Offer {
        maker,
        taker,
        token_a: f.address(&env, "token_a"),
        token_b: f.address(&env, "token_b"),
        leg_a_hash: env.crypto().sha256(&leg_a).to_bytes(),
        h_terms: f.fixed(&env, "h_terms"),
        expiry: NOW + 3_600,
    };
    let offer_id = trade.create_offer(&offer);
    env.set_auths(&[]);
    let (leg_b, proof) = (f.bytes(&env, "leg_b"), f.bytes(&env, "proof"));
    Setup { env, f, trade, offer, offer_id, leg_a, leg_b, proof }
}

impl Setup {
    fn settle(&self) -> Result<(), Error> {
        self.settle_with(&self.leg_a, &self.leg_b, &self.proof)
    }

    // maker signs only (offer_id, leg_a_hash); taker signs the full settle call
    fn settle_with(&self, leg_a: &Bytes, leg_b: &Bytes, proof: &Bytes) -> Result<(), Error> {
        let (env, o) = (&self.env, &self.offer);
        let maker_transfer = MockAuthInvoke {
            contract: &o.token_a,
            fn_name: "confidential_transfer",
            args: (&o.maker, &o.taker, leg_a).into_val(env),
            sub_invokes: &[],
        };
        let taker_transfer = MockAuthInvoke {
            contract: &o.token_b,
            fn_name: "confidential_transfer",
            args: (&o.taker, &o.maker, leg_b).into_val(env),
            sub_invokes: &[],
        };
        let maker = MockAuth {
            address: &o.maker,
            invoke: &MockAuthInvoke {
                contract: &self.trade.address,
                fn_name: "settle",
                args: (self.offer_id, env.crypto().sha256(leg_a).to_bytes()).into_val(env),
                sub_invokes: &[maker_transfer],
            },
        };
        let taker = MockAuth {
            address: &o.taker,
            invoke: &MockAuthInvoke {
                contract: &self.trade.address,
                fn_name: "settle",
                args: (self.offer_id, leg_a, leg_b, proof).into_val(env),
                sub_invokes: &[taker_transfer],
            },
        };
        self.trade
            .mock_auths(&[maker, taker])
            .try_settle(&self.offer_id, leg_a, leg_b, proof)
            .map(|ok| ok.unwrap())
            .map_err(|e| e.expect("a ConfiTrade error"))
    }


    fn balances(&self) -> std::vec::Vec<BytesN<64>> {
        let mut out = std::vec::Vec::new();
        for token in [&self.offer.token_a, &self.offer.token_b] {
            for who in [&self.offer.maker, &self.offer.taker] {
                let account = ConfidentialTokenClient::new(&self.env, token).confidential_balance(who);
                out.push(account.spendable_commitment);
                out.push(account.receiving_commitment);
            }
        }
        out
    }

    fn assert_refused(&self, result: Result<(), Error>, expected: Error, before: &[BytesN<64>]) {
        assert_eq!(result, Err(expected));
        assert_eq!(self.balances(), before, "a refused settlement must move nothing");
    }
}

#[test]
fn settles_both_legs_through_the_real_token() {
    let s = setup();
    s.env.cost_estimate().budget().reset_unlimited();
    assert_eq!(s.settle(), Ok(()));
    let cost = s.env.cost_estimate().budget();
    let (cpu, mem) = (cost.cpu_instruction_cost(), cost.memory_bytes_cost());
    std::println!("settle, three UltraHonk proofs: cpu={cpu} mem={mem}");
    assert!(cpu < 400_000_000, "over the network's transaction limit");

    let account = |token, who| ConfidentialTokenClient::new(&s.env, token).confidential_balance(who);
    let o = &s.offer;
    assert_eq!(
        account(&o.token_a, &o.maker).spendable_commitment,
        s.f.fixed(&s.env, "maker_spendable_after")
    );
    assert_eq!(
        account(&o.token_b, &o.taker).spendable_commitment,
        s.f.fixed(&s.env, "taker_spendable_after")
    );
    // each side received the other's transfer commitment
    let received = |token, who| account(token, who).receiving_commitment;
    let sent = |leg| s.env.as_contract(&s.trade.address, || crate::transfer_commitment(&s.env, leg));
    assert_eq!(received(&o.token_a, &o.taker), sent(&s.leg_a).unwrap());
    assert_eq!(received(&o.token_b, &o.maker), sent(&s.leg_b).unwrap());
}

// maker already signed, taker tries to short-pay with an otherwise valid transfer + proof
#[test]
fn an_underpaying_taker_is_refused() {
    let s = setup();
    let before = s.balances();
    let leg_b = s.f.bytes(&s.env, "leg_b_short");
    let proof = s.f.bytes(&s.env, "proof_short");
    s.assert_refused(s.settle_with(&s.leg_a, &leg_b, &proof), Error::TermsNotMet, &before);
    // pairing the short transfer with the full-amount proof also fails
    s.assert_refused(s.settle_with(&s.leg_a, &leg_b, &s.proof), Error::TermsNotMet, &before);
    assert_eq!(s.settle(), Ok(()), "the honest settlement still works afterwards");
}

#[test]
fn a_corrupted_proof_is_refused() {
    let s = setup();
    let before = s.balances();
    let mut bad = s.proof.clone();
    let last = bad.len() - 1;
    bad.set(last, bad.get(last).unwrap() ^ 1);
    s.assert_refused(s.settle_with(&s.leg_a, &s.leg_b, &bad), Error::TermsNotMet, &before);
    let short = s.proof.slice(0..100);
    s.assert_refused(s.settle_with(&s.leg_a, &s.leg_b, &short), Error::InvalidProofLength, &before);
}

#[test]
fn malformed_or_swapped_legs_are_refused() {
    let s = setup();
    let before = s.balances();
    let not_a_transfer = 5u32.to_xdr(&s.env);
    s.assert_refused(
        s.settle_with(&s.leg_a, &not_a_transfer, &s.proof),
        Error::InvalidTransferData,
        &before,
    );
    s.assert_refused(s.settle_with(&s.leg_b, &s.leg_a, &s.proof), Error::WrongMakerLeg, &before);
}

#[test]
fn an_offer_settles_once() {
    let s = setup();
    assert_eq!(s.settle(), Ok(()));
    let after = s.balances();
    s.assert_refused(s.settle(), Error::OfferNotFound, &after);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn the_taker_cannot_settle_without_the_maker() {
    let s = setup();
    let taker = MockAuth {
        address: &s.offer.taker,
        invoke: &MockAuthInvoke {
            contract: &s.trade.address,
            fn_name: "settle",
            args: (s.offer_id, &s.leg_a, &s.leg_b, &s.proof).into_val(&s.env),
            sub_invokes: &[],
        },
    };
    s.trade
        .mock_auths(&[taker])
        .settle(&s.offer_id, &s.leg_a, &s.leg_b, &s.proof);
}

#[test]
fn an_expired_offer_cannot_settle_and_anyone_can_clear_it() {
    let s = setup();
    assert_eq!(s.trade.try_clear_expired(&s.offer_id), Err(Ok(Error::OfferNotExpired)));
    s.env.ledger().set_timestamp(s.offer.expiry + 1);
    assert_eq!(s.settle(), Err(Error::OfferExpired));
    s.trade.clear_expired(&s.offer_id);
    assert_eq!(s.trade.try_get_offer(&s.offer_id), Err(Ok(Error::OfferNotFound)));
}

#[test]
fn only_the_maker_can_cancel() {
    let s = setup();
    assert!(s.trade.try_cancel_offer(&s.offer_id).is_err());
    s.trade
        .mock_auths(&[MockAuth {
            address: &s.offer.maker,
            invoke: &MockAuthInvoke {
                contract: &s.trade.address,
                fn_name: "cancel_offer",
                args: (s.offer_id,).into_val(&s.env),
                sub_invokes: &[],
            },
        }])
        .cancel_offer(&s.offer_id);
    assert_eq!(s.settle(), Err(Error::OfferNotFound));
}

#[test]
fn bad_offers_are_refused() {
    let s = setup();
    s.env.mock_all_auths();
    let refused = |change: fn(&mut Offer)| {
        let mut offer = s.offer.clone();
        change(&mut offer);
        s.trade.try_create_offer(&offer).unwrap_err().unwrap()
    };
    assert_eq!(refused(|o| o.token_b = o.token_a.clone()), Error::SameToken);
    assert_eq!(refused(|o| o.taker = o.maker.clone()), Error::SelfTrade);
    assert_eq!(refused(|o| o.expiry = NOW), Error::InvalidExpiry);
    assert_eq!(refused(|o| o.expiry = NOW + 8 * 24 * 3_600), Error::InvalidExpiry);
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")]
fn auditor_keys_cannot_be_replaced() {
    let s = setup();
    s.env.mock_all_auths();
    let auditor = stellar_confidential::auditor::ConfidentialAuditorClient::new(
        &s.env,
        &s.env.register(ConfiAuditor, (s.f.fixed::<64>(&s.env, "auditor_key"),)),
    );
    auditor.rotate_key(&0, &s.f.fixed(&s.env, "auditor_key"), &s.offer.maker);
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")]
fn auditor_keys_cannot_be_registered_after_deploy() {
    let s = setup();
    s.env.mock_all_auths();
    let auditor = stellar_confidential::auditor::ConfidentialAuditorClient::new(
        &s.env,
        &s.env.register(ConfiAuditor, (s.f.fixed::<64>(&s.env, "auditor_key"),)),
    );
    auditor.register_key(&1, &s.f.fixed(&s.env, "auditor_key"), &s.offer.maker);
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")]
fn verifier_keys_cannot_be_replaced() {
    let s = setup();
    s.env.mock_all_auths();
    let vks: Vec<(CircuitType, Bytes)> = vec![
        &s.env,
        (CircuitType::Register, Bytes::from_slice(&s.env, REGISTER_VK)),
        (CircuitType::Transfer, Bytes::from_slice(&s.env, TRANSFER_VK)),
    ];
    let verifier = stellar_confidential::verifier::ConfidentialVerifierClient::new(
        &s.env,
        &s.env.register(ConfiVerifier, (vks,)),
    );
    verifier.update_verification_key(
        &CircuitType::Transfer,
        &Bytes::from_slice(&s.env, TRANSFER_VK),
        &s.offer.maker,
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")]
fn verifier_keys_cannot_be_registered_after_deploy() {
    let s = setup();
    s.env.mock_all_auths();
    let vks: Vec<(CircuitType, Bytes)> = vec![
        &s.env,
        (CircuitType::Register, Bytes::from_slice(&s.env, REGISTER_VK)),
    ];
    let verifier = stellar_confidential::verifier::ConfidentialVerifierClient::new(
        &s.env,
        &s.env.register(ConfiVerifier, (vks,)),
    );
    verifier.register_verification_key(
        &CircuitType::Transfer,
        &Bytes::from_slice(&s.env, TRANSFER_VK),
        &s.offer.maker,
    );
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn the_maker_cannot_settle_without_the_taker() {
    let s = setup();
    let maker_transfer = MockAuthInvoke {
        contract: &s.offer.token_a,
        fn_name: "confidential_transfer",
        args: (&s.offer.maker, &s.offer.taker, &s.leg_a).into_val(&s.env),
        sub_invokes: &[],
    };
    let maker = MockAuth {
        address: &s.offer.maker,
        invoke: &MockAuthInvoke {
            contract: &s.trade.address,
            fn_name: "settle",
            args: (s.offer_id, s.env.crypto().sha256(&s.leg_a).to_bytes()).into_val(&s.env),
            sub_invokes: &[maker_transfer],
        },
    };
    s.trade
        .mock_auths(&[maker])
        .settle(&s.offer_id, &s.leg_a, &s.leg_b, &s.proof);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn the_taker_cannot_cancel_an_offer() {
    let s = setup();
    let taker = MockAuth {
        address: &s.offer.taker,
        invoke: &MockAuthInvoke {
            contract: &s.trade.address,
            fn_name: "cancel_offer",
            args: (s.offer_id,).into_val(&s.env),
            sub_invokes: &[],
        },
    };
    s.trade.mock_auths(&[taker]).cancel_offer(&s.offer_id);
}

#[test]
fn an_offer_settles_at_exact_expiry_boundary() {
    let s = setup();
    s.env.ledger().set_timestamp(s.offer.expiry);
    assert_eq!(s.settle(), Ok(()));
}

#[test]
fn malformed_maker_leg_is_refused() {
    let s = setup();
    let bad_leg_a = 5u32.to_xdr(&s.env);
    let mut bad_offer = s.offer.clone();
    bad_offer.leg_a_hash = s.env.crypto().sha256(&bad_leg_a).to_bytes();
    s.env.mock_all_auths();
    let bad_id = s.trade.create_offer(&bad_offer);
    s.env.set_auths(&[]);
    let before = s.balances();

    let maker = MockAuth {
        address: &bad_offer.maker,
        invoke: &MockAuthInvoke {
            contract: &s.trade.address,
            fn_name: "settle",
            args: (bad_id, bad_offer.leg_a_hash.clone()).into_val(&s.env),
            sub_invokes: &[],
        },
    };
    let taker = MockAuth {
        address: &bad_offer.taker,
        invoke: &MockAuthInvoke {
            contract: &s.trade.address,
            fn_name: "settle",
            args: (bad_id, &bad_leg_a, &s.leg_b, &s.proof).into_val(&s.env),
            sub_invokes: &[],
        },
    };
    let res = s
        .trade
        .mock_auths(&[maker, taker])
        .try_settle(&bad_id, &bad_leg_a, &s.leg_b, &s.proof)
        .map(|ok| ok.unwrap())
        .map_err(|e| e.expect("a ConfiTrade error"));
    s.assert_refused(res, Error::InvalidTransferData, &before);
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")]
fn invalid_constructor_vk_is_refused() {
    let env = Env::default();
    let bad_vk = Bytes::from_slice(&env, &[0u8; 32]);
    env.register(ConfiTrade, (bad_vk,));
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn maker_auth_cannot_be_replayed_across_offers() {
    let s = setup();
    s.env.mock_all_auths();
    let second_id = s.trade.create_offer(&s.offer);
    s.env.set_auths(&[]);
    assert_ne!(second_id, s.offer_id);

    // Maker signed for offer_id (1), not second_id (2).
    let maker_transfer = MockAuthInvoke {
        contract: &s.offer.token_a,
        fn_name: "confidential_transfer",
        args: (&s.offer.maker, &s.offer.taker, &s.leg_a).into_val(&s.env),
        sub_invokes: &[],
    };
    let maker_for_first = MockAuth {
        address: &s.offer.maker,
        invoke: &MockAuthInvoke {
            contract: &s.trade.address,
            fn_name: "settle",
            args: (s.offer_id, s.env.crypto().sha256(&s.leg_a).to_bytes()).into_val(&s.env),
            sub_invokes: &[maker_transfer],
        },
    };
    let taker_transfer = MockAuthInvoke {
        contract: &s.offer.token_b,
        fn_name: "confidential_transfer",
        args: (&s.offer.taker, &s.offer.maker, &s.leg_b).into_val(&s.env),
        sub_invokes: &[],
    };
    let taker_for_second = MockAuth {
        address: &s.offer.taker,
        invoke: &MockAuthInvoke {
            contract: &s.trade.address,
            fn_name: "settle",
            args: (second_id, &s.leg_a, &s.leg_b, &s.proof).into_val(&s.env),
            sub_invokes: &[taker_transfer],
        },
    };
    s.trade
        .mock_auths(&[maker_for_first, taker_for_second])
        .settle(&second_id, &s.leg_a, &s.leg_b, &s.proof);
}
