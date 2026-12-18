#![no_std]
//! OpenZeppelin's `ConfidentialToken`, deployed as it is. This file only wires up storage: every
//! balance rule and proof check is the library's. It wraps an ordinary SEP-41 token.

use soroban_sdk::{contract, contractimpl, Address, Bytes, Env};
use stellar_confidential::{
    storage as confidential, ConfidentialAccount, ConfidentialToken, NoHooks, SpenderDelegation,
};

#[contract]
pub struct ConfiToken;

#[contractimpl]
impl ConfiToken {
    pub fn __constructor(e: &Env, underlying: Address, verifier: Address, auditor: Address) {
        confidential::set_underlying_asset(e, &underlying);
        confidential::set_verifier(e, &verifier);
        confidential::set_auditor(e, &auditor);
        confidential::set_address_as_field_element(e);
    }
}

#[contractimpl(contracttrait)]
impl ConfidentialToken for ConfiToken {
    type Hooks = NoHooks;
}
