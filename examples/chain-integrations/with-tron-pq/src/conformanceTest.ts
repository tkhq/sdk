/**
 * Conformance of `src/tip899/falcon.ts` against the official TIP-899 reference
 * vector.
 *
 * `src/tip899/fixtures/fn-dsa-512.json` is the public, test-only FN-DSA-512
 * fixture from the TIP-899 conformance baseline, produced by the Falcon
 * reference implementation (2021-11-01) plus BouncyCastle 1.84 — the same
 * implementations java-tron verifies with. Its seeds are fixed and public and it
 * carries its own warning: never use them for real keys.
 *
 * Source: https://github.com/tron-nile-testnet/nile-testnet
 *         example/pqc-example/conformance/fixtures/fn-dsa-512.json
 *
 * Checking against this answers the question that matters most for this example:
 * does the JavaScript Falcon implementation interoperate with the one on chain?
 * `@noble/post-quantum` implements Falcon **Round 3**, explicitly not FIPS-206
 * FN-DSA, and its README warns the two will likely be incompatible. TIP-899's
 * `FN_DSA_512` is produced by the Round 3 reference implementation, so they do
 * interoperate today — but if TRON retargets a later FIPS-206 draft, this test
 * is what will catch it.
 *
 * Needs no credentials, no funds and no network.
 */
import { keccak_256 } from '@noble/hashes/sha3.js';
import bs58check from 'bs58check';

import fixture from './tip899/fixtures/fn-dsa-512.json';
import * as falcon from './tip899/falcon';

let failures = 0;

function check(name: string, assertion: () => boolean | void, detail?: string) {
  try {
    if (assertion() === false) throw new Error(detail ?? 'check returned false');
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failures++;
    console.log(`  ❌ ${name}\n       ${(error as Error).message}`);
  }
}

const bytes = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex, 'hex'));

function main() {
  const message = bytes(fixture.message.hex);
  const publicKey = bytes(fixture.publicKey.hex);
  const signature = bytes(fixture.signature.hex);
  const referenceKey = bytes(fixture.referenceRepresentation.publicKeyHex);

  console.log(`TIP-899 conformance: ${fixture.vectorId}`);
  console.log(`Produced by: ${fixture.provenance.producer}\n`);

  console.log('Vector shape');
  check(
    `public key is ${falcon.WIRE_PUBLIC_KEY_BYTES} bytes`,
    () => publicKey.length === falcon.WIRE_PUBLIC_KEY_BYTES,
    `got ${publicKey.length}`,
  );
  check(
    'signature is headed and within the length window',
    () =>
      signature[0] === falcon.SIGNATURE_HEADER && falcon.isWireSignatureLength(signature.length),
    `header 0x${signature[0]?.toString(16)}, length ${signature.length}`,
  );

  console.log('\nInteroperability with the on-chain implementation');
  check(
    'our verifier accepts the reference signature',
    () => falcon.verify(signature, message, publicKey),
    '@noble/post-quantum rejected a signature java-tron accepts — the Falcon ' +
      'variant may have diverged from Round 3',
  );
  check('the 0x09 header strips to the wire key', () => {
    const stripped = falcon.toWirePublicKey(referenceKey);
    return Buffer.compare(Buffer.from(stripped), Buffer.from(publicKey)) === 0;
  });

  console.log('\nAddress derivation');
  const raw = new Uint8Array(21);
  raw[0] = 0x41;
  raw.set(keccak_256(publicKey).subarray(12, 32), 1);
  check(
    'derived hex address matches the fixture',
    () => falcon.deriveAddress(publicKey).hex === fixture.tronAddress.hex,
    `ours ${falcon.deriveAddress(publicKey).hex} vs ${fixture.tronAddress.hex}`,
  );
  check(
    'derived base58 address matches the fixture',
    () => falcon.deriveAddress(publicKey).base58 === fixture.tronAddress.base58Check,
    `ours ${falcon.deriveAddress(publicKey).base58} vs ${fixture.tronAddress.base58Check}`,
  );
  check(
    'bs58check agrees with the fixture encoding',
    () => bs58check.encode(raw) === fixture.tronAddress.base58Check,
  );

  console.log('\nTVM precompile input layout');
  const slot = falcon.toPrecompileSlot(signature);
  const input = new Uint8Array(message.length + slot.length + publicKey.length);
  input.set(message, 0);
  input.set(slot, message.length);
  input.set(publicKey, message.length + slot.length);
  check(
    `input is ${fixture.precompile.inputLength} bytes`,
    () => input.length === fixture.precompile.inputLength,
    `got ${input.length}`,
  );
  check(
    'input matches the fixture byte for byte',
    () => Buffer.from(input).toString('hex') === fixture.precompile.inputHex,
    'our precompile encoding diverges from the reference',
  );
  check('slot round-trips back to the headed signature', () => {
    const recovered = falcon.fromPrecompileSlot(slot);
    return Buffer.compare(Buffer.from(recovered), Buffer.from(signature)) === 0;
  });

  console.log(
    failures === 0
      ? '\nConformant with the TIP-899 reference vector. ✅'
      : `\n${failures} check(s) failed. ❌`,
  );
  if (failures > 0) process.exitCode = 1;
}

main();
