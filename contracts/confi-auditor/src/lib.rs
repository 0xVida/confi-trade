#![no_std]
//! OpenZeppelin's `ConfidentialAuditor` with one key, id 0, fixed at deployment.

use soroban_sdk::{contract, contracterror, contractimpl, panic_with_error, Address, BytesN, Env};
use stellar_confidential::auditor::{storage as auditor, ConfidentialAuditor};

#[contracterror]
#[repr(u32)]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    KeysAreImmutable = 1,
}

#[contract]
pub struct ConfiAuditor;

#[contractimpl]
impl ConfiAuditor {
    pub fn __constructor(e: &Env, key: BytesN<64>) {
        auditor::register_key(e, 0, &key);
    }
}

#[contractimpl(contracttrait)]
impl ConfidentialAuditor for ConfiAuditor {
    fn register_key(e: &Env, _auditor_id: u32, _point: BytesN<64>, _operator: Address) {
        panic_with_error!(e, Error::KeysAreImmutable)
    }

    fn rotate_key(e: &Env, _auditor_id: u32, _new_point: BytesN<64>, _operator: Address) {
        panic_with_error!(e, Error::KeysAreImmutable)
    }
}
