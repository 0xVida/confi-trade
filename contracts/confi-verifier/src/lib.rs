#![no_std]
//! OpenZeppelin's `ConfidentialVerifier` with keys that are fixed at deployment. Replacing a key
//! would let its holder forge balances, so nobody can.

use soroban_sdk::{
    contract, contracterror, contractimpl, panic_with_error, Address, Bytes, Env, Vec,
};
use stellar_confidential::verifier::{storage as verifier, CircuitType, ConfidentialVerifier};

#[contracterror]
#[repr(u32)]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    KeysAreImmutable = 1,
}

#[contract]
pub struct ConfiVerifier;

#[contractimpl]
impl ConfiVerifier {
    pub fn __constructor(e: &Env, keys: Vec<(CircuitType, Bytes)>) {
        for (circuit, key) in keys.iter() {
            verifier::register_verification_key(e, circuit, &key);
        }
    }
}

#[contractimpl(contracttrait)]
impl ConfidentialVerifier for ConfiVerifier {
    fn register_verification_key(e: &Env, _circuit_type: CircuitType, _verification_key: Bytes, _operator: Address) {
        panic_with_error!(e, Error::KeysAreImmutable)
    }

    fn update_verification_key(e: &Env, _circuit_type: CircuitType, _new_verification_key: Bytes, _operator: Address) {
        panic_with_error!(e, Error::KeysAreImmutable)
    }
}
