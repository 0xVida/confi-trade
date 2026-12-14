#!/usr/bin/env bash
# Rebuilds the dvp_match circuit and its verification key. Only needed after changing the circuit:
# the results are committed. Requires nargo 1.0.0-beta.11 and bb 0.87.0.
set -euo pipefail
cd "$(dirname "$0")/dvp_match"
out=../../web

nargo test
nargo compile
bb write_vk -s ultra_honk -b target/dvp_match.json -o target

# The Soroban verifier's key format is bb's, minus the redundant four bytes at offset 32.
{ head -c 32 target/vk; tail -c +37 target/vk; } > "$out/contract/vks/dvp_match.vk.bin"
cp target/dvp_match.json "$out/circuits/dvp_match.json"
