#![no_std]
//! ConfiTrade: atomic delivery-versus-payment between two OpenZeppelin confidential tokens.
//!
//! The maker posts a hash of the quote and signs one leg, then can go offline. The taker later
//! supplies the other leg with a proof that both hidden amounts match the quote. The maker's
//! signature does not cover the taker's leg, so that proof is what protects the maker from being
//! underpaid.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, xdr::FromXdr, Address,
    Bytes, BytesN, Env, IntoVal,
};
use stellar_confidential::{storage::TransferData, ConfidentialTokenClient};
use ultrahonk_soroban_verifier::{UltraHonkVerifier, PROOF_BYTES};

const DAY_IN_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 29 * DAY_IN_LEDGERS;
const TTL_EXTEND_TO: u32 = 30 * DAY_IN_LEDGERS;
/// Offers must expire while their storage entry is still guaranteed to be live.
const MAX_OFFER_SECS: u64 = 7 * 24 * 3_600;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Vk,
    NextOfferId,
    Offer(u64),
}

/// The public part of a trade. It reveals who trades which tokens, but no amounts.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Offer {
    pub maker: Address,
    pub taker: Address,
    pub token_a: Address,
    pub token_b: Address,
    /// SHA-256 of the maker's `TransferData`, which fixes the maker's leg.
    pub leg_a_hash: BytesN<32>,
    /// `Poseidon2(DVP_TERMS, amount_a, amount_b, salt)`.
    pub h_terms: BytesN<32>,
    /// Last ledger timestamp at which the offer can settle.
    pub expiry: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OfferCreated {
    #[topic]
    pub offer_id: u64,
    pub offer: Offer,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OfferSettled {
    #[topic]
    pub offer_id: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OfferCancelled {
    #[topic]
    pub offer_id: u64,
}

#[contracterror]
#[repr(u32)]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    InvalidVerificationKey = 1,
    SameToken = 2,
    SelfTrade = 3,
    InvalidExpiry = 4,
    OfferNotFound = 5,
    OfferExpired = 6,
    OfferNotExpired = 7,
    WrongMakerLeg = 8,
    InvalidTransferData = 9,
    InvalidProofLength = 10,
    TermsNotMet = 11,
}

#[contract]
pub struct ConfiTrade;

#[contractimpl]
impl ConfiTrade {
    /// Stores the `dvp_match` verification key. There is no way to change it later.
    pub fn __constructor(env: Env, vk: Bytes) -> Result<(), Error> {
        UltraHonkVerifier::new(&env, &vk).map_err(|_| Error::InvalidVerificationKey)?;
        env.storage().instance().set(&DataKey::Vk, &vk);
        env.storage().instance().set(&DataKey::NextOfferId, &1u64);
        Ok(())
    }

    pub fn create_offer(env: Env, offer: Offer) -> Result<u64, Error> {
        offer.maker.require_auth();
        if offer.token_a == offer.token_b {
            return Err(Error::SameToken);
        }
        if offer.maker == offer.taker {
            return Err(Error::SelfTrade);
        }
        let now = env.ledger().timestamp();
        if offer.expiry <= now || offer.expiry > now + MAX_OFFER_SECS {
            return Err(Error::InvalidExpiry);
        }

        let offer_id: u64 = env.storage().instance().get(&DataKey::NextOfferId).unwrap();
        env.storage()
            .instance()
            .set(&DataKey::NextOfferId, &(offer_id + 1));
        env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);

        let key = DataKey::Offer(offer_id);
        env.storage().persistent().set(&key, &offer);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        OfferCreated { offer_id, offer }.publish(&env);
        Ok(offer_id)
    }

    /// Settles both legs, or neither.
    ///
    /// The taker authorizes the whole call. The maker authorizes `(offer_id, sha256(leg_a))` and
    /// the transfer of leg A only, so the maker can sign before the taker's leg exists.
    pub fn settle(
        env: Env,
        offer_id: u64,
        leg_a: Bytes,
        leg_b: Bytes,
        proof: Bytes,
    ) -> Result<(), Error> {
        let offer = load(&env, offer_id)?;
        if env.ledger().timestamp() > offer.expiry {
            return Err(Error::OfferExpired);
        }
        let leg_a_hash = env.crypto().sha256(&leg_a).to_bytes();
        if leg_a_hash != offer.leg_a_hash {
            return Err(Error::WrongMakerLeg);
        }
        offer.taker.require_auth();
        offer
            .maker
            .require_auth_for_args((offer_id, leg_a_hash).into_val(&env));

        verify_terms(
            &env,
            &transfer_commitment(&env, &leg_a)?,
            &transfer_commitment(&env, &leg_b)?,
            &offer.h_terms,
            &proof,
        )?;

        // Removed before the external calls, so nothing can settle the same offer twice.
        env.storage().persistent().remove(&DataKey::Offer(offer_id));
        ConfidentialTokenClient::new(&env, &offer.token_a).confidential_transfer(
            &offer.maker,
            &offer.taker,
            &leg_a,
        );
        ConfidentialTokenClient::new(&env, &offer.token_b).confidential_transfer(
            &offer.taker,
            &offer.maker,
            &leg_b,
        );
        OfferSettled { offer_id }.publish(&env);
        Ok(())
    }

    /// Lets the maker withdraw an offer. The signed leg becomes useless with it.
    pub fn cancel_offer(env: Env, offer_id: u64) -> Result<(), Error> {
        load(&env, offer_id)?.maker.require_auth();
        remove(&env, offer_id);
        Ok(())
    }

    /// Lets anyone clear an expired offer.
    pub fn clear_expired(env: Env, offer_id: u64) -> Result<(), Error> {
        if env.ledger().timestamp() <= load(&env, offer_id)?.expiry {
            return Err(Error::OfferNotExpired);
        }
        remove(&env, offer_id);
        Ok(())
    }

    pub fn get_offer(env: Env, offer_id: u64) -> Result<Offer, Error> {
        load(&env, offer_id)
    }

    pub fn verification_key(env: Env) -> Bytes {
        env.storage().instance().get(&DataKey::Vk).unwrap()
    }
}

fn load(env: &Env, offer_id: u64) -> Result<Offer, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Offer(offer_id))
        .ok_or(Error::OfferNotFound)
}

fn remove(env: &Env, offer_id: u64) {
    env.storage().persistent().remove(&DataKey::Offer(offer_id));
    OfferCancelled { offer_id }.publish(env);
}

/// The amount commitment inside a leg. The token later proves it matches what it really moves.
fn transfer_commitment(env: &Env, leg: &Bytes) -> Result<BytesN<64>, Error> {
    TransferData::from_xdr(env, leg)
        .map(|data| data.payload.c_transfer)
        .map_err(|_| Error::InvalidTransferData)
}

/// Verifies `dvp_match` over the public inputs `C_A || C_B || h_terms`.
fn verify_terms(
    env: &Env,
    c_a: &BytesN<64>,
    c_b: &BytesN<64>,
    h_terms: &BytesN<32>,
    proof: &Bytes,
) -> Result<(), Error> {
    if proof.len() as usize != PROOF_BYTES {
        return Err(Error::InvalidProofLength);
    }
    let mut public_inputs = Bytes::from(c_a.clone());
    public_inputs.append(c_b.as_ref());
    public_inputs.append(h_terms.as_ref());
    let vk: Bytes = env.storage().instance().get(&DataKey::Vk).unwrap();
    UltraHonkVerifier::new(env, &vk)
        .map_err(|_| Error::InvalidVerificationKey)?
        .verify(proof, &public_inputs)
        .map_err(|_| Error::TermsNotMet)
}

#[cfg(test)]
mod test;
