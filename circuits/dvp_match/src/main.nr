// dvp_match: proves that two hidden transfer amounts are the two sides of an agreed quote.
//
// Public:  C_A, C_B  the `c_transfer` commitments of the two confidential transfers
//          h_terms   the hash of the quote that the maker posted
// Private: the two amounts, the two blinding factors and the quote's salt
//
// It proves that C_A opens to v_a, that C_B opens to v_b, that both amounts are in [1, 2^64), and
// that h_terms = Poseidon2(DVP_TERMS, v_a, v_b, salt).

use std::embedded_curve_ops::{EmbeddedCurvePoint, EmbeddedCurveScalar, multi_scalar_mul};
use std::hash::poseidon2_permutation;

// Barretenberg's Pedersen generators ("DEFAULT_DOMAIN_SEPARATOR", indices 0 and 1), the same pair
// that OpenZeppelin's stellar-confidential v0.8.0 commits with.
global G: EmbeddedCurvePoint = EmbeddedCurvePoint {
    x: 0x083e7911d835097629f0067531fc15cafd79a89beecb39903f69572c636f4a5a,
    y: 0x1a7f5efaad7f315c25a918f30cc8d7333fccab7ad7c90f14de81bcc528f9935d,
    is_infinite: false,
};
global H: EmbeddedCurvePoint = EmbeddedCurvePoint {
    x: 0x054aa86a73cb8a34525e5bbed6e43ba1198e860f5f3950268f71df4591bde402,
    y: 0x209dcfbf2cfb57f9f6046f44d71ac6faf87254afc7407c04eb621a6287cac126,
    is_infinite: false,
};

/// Domain tag, the ASCII bytes of "DVP1". Far from the small tags OpenZeppelin uses.
global DVP_TERMS: Field = 0x44565031;

/// Sponge IV for four absorbed elements, as in Noir's Poseidon2 hasher: length * 2^64.
global IV_4: Field = 0x040000000000000000;

unconstrained fn point_hint(p: EmbeddedCurvePoint, _anchor: Field) -> EmbeddedCurvePoint {
    p
}

/// Returns `p` as a witness. With constant generators, Barretenberg uses lookup tables whose read
/// counts would leak parts of the secret scalars from a non-ZK proof. The technique, and the need
/// to check the hint *after* the multiplication, come from OpenZeppelin's circuit library.
fn as_witness(p: EmbeddedCurvePoint, anchor: Field) -> EmbeddedCurvePoint {
    // Safety: `commit` constrains the result with `assert_is`.
    unsafe { point_hint(p, anchor) }
}

fn assert_is(w: EmbeddedCurvePoint, p: EmbeddedCurvePoint) {
    assert(w.x == p.x);
    assert(w.y == p.y);
    assert(w.is_infinite == p.is_infinite);
}

fn commit(value: Field, blinding: Field) -> EmbeddedCurvePoint {
    let g = as_witness(G, value);
    let h = as_witness(H, blinding);
    let out = multi_scalar_mul(
        [g, h],
        [EmbeddedCurveScalar::from_field(value), EmbeddedCurveScalar::from_field(blinding)],
    );
    assert_is(g, G);
    assert_is(h, H);
    out
}

fn hash_terms(v_a: Field, v_b: Field, salt: Field) -> Field {
    let state = poseidon2_permutation([DVP_TERMS, v_a, v_b, IV_4], 4);
    poseidon2_permutation([state[0] + salt, state[1], state[2], state[3]], 4)[0]
}

/// A cast such as `v as u64` truncates, so it would accept a "negative" amount near the field
/// modulus. This constrains the value itself.
fn assert_amount(v: Field) {
    v.assert_max_bit_size::<64>();
    assert(v != 0, "amount must be positive");
}

fn main(
    c_a_x: pub Field,
    c_a_y: pub Field,
    c_b_x: pub Field,
    c_b_y: pub Field,
    h_terms: pub Field,
    v_a: Field,
    r_a: Field,
    v_b: Field,
    r_b: Field,
    salt: Field,
) {
    assert_amount(v_a);
    assert_amount(v_b);

    let c_a = commit(v_a, r_a);
    assert(c_a.x == c_a_x, "C_A mismatch");
    assert(c_a.y == c_a_y, "C_A mismatch");

    let c_b = commit(v_b, r_b);
    assert(c_b.x == c_b_x, "C_B mismatch");
    assert(c_b.y == c_b_y, "C_B mismatch");

    assert(hash_terms(v_a, v_b, salt) == h_terms, "terms mismatch");
}

mod tests {
    use super::{commit, hash_terms, main};

    global R_A: Field = 0x1234567890abcdef1234567890abcdef;
    global R_B: Field = 0xfedcba0987654321fedcba0987654321;
    global SALT: Field = 0x5a17;

    /// Commits honestly to `v_a` and `v_b` against a quote for `quoted_a` and `quoted_b`.
    fn check(v_a: Field, v_b: Field, quoted_a: Field, quoted_b: Field) {
        let a = commit(v_a, R_A);
        let b = commit(v_b, R_B);
        let h = hash_terms(quoted_a, quoted_b, SALT);
        main(a.x, a.y, b.x, b.y, h, v_a, R_A, v_b, R_B, SALT);
    }

    #[test]
    fn accepts_the_agreed_amounts() {
        check(1000000, 920000, 1000000, 920000);
        check(1, 0xffffffffffffffff, 1, 0xffffffffffffffff);
    }

    #[test(should_fail_with = "terms mismatch")]
    fn rejects_a_short_payment() {
        check(1000000, 919999, 1000000, 920000);
    }

    #[test(should_fail_with = "terms mismatch")]
    fn rejects_swapped_amounts() {
        check(920000, 1000000, 1000000, 920000);
    }

    #[test(should_fail_with = "amount must be positive")]
    fn rejects_zero() {
        check(0, 920000, 0, 920000);
    }

    #[test(should_fail)]
    fn rejects_a_negative_amount() {
        check(-1000000, 920000, -1000000, 920000);
    }

    #[test(should_fail)]
    fn rejects_an_amount_over_64_bits() {
        check(0x010000000000000000, 920000, 0x010000000000000000, 920000);
    }

    #[test(should_fail_with = "C_B mismatch")]
    fn rejects_a_commitment_to_something_else() {
        let a = commit(1000000, R_A);
        let b = commit(1, R_B);
        let h = hash_terms(1000000, 920000, SALT);
        main(a.x, a.y, b.x, b.y, h, 1000000, R_A, 920000, R_B, SALT);
    }
}
