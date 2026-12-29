/**
 * Offline conformance checks for the TIP-899 encodings in `src/tip899/falcon.ts`.
 *
 * Needs no credentials, no funds and no network: run it to confirm the encoding
 * rules hold on your machine before spending testnet TRX on a broadcast.
 */
import { keccak_256 } from '@noble/hashes/sha3.js';

import * as falcon from './tip899/falcon';

let failures = 0;

function check(name: string, assertion: () => void) {
  try {
    assertion();
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failures++;
    console.log(`  ❌ ${name}\n       ${(error as Error).message}`);
  }
}

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function assertThrows(fn: () => unknown, matching: RegExp) {
  let threw: Error | undefined;
  try {
    fn();
  } catch (error) {
    threw = error as Error;
  }
  if (!threw) throw new Error('expected a throw, got none');
  if (!matching.test(threw.message)) {
    throw new Error(`error did not match ${matching}: ${threw.message}`);
  }
}

async function main() {
  console.log('TIP-899 FN_DSA_512 encoding conformance\n');

  const keyPair = falcon.generateKeyPair();
  const message = new Uint8Array(32).fill(0xab); // stands in for a 32-byte txid

  console.log('Public key');
  check('wire public key is exactly 896 bytes', () =>
    assert(
      keyPair.publicKey.length === falcon.WIRE_PUBLIC_KEY_BYTES,
      `got ${keyPair.publicKey.length}`,
    ),
  );
  check('reference encoding round-trips through the 0x09 header', () => {
    const tagged = falcon.toReferencePublicKey(keyPair.publicKey);
    assert(tagged.length === 897, `tagged length ${tagged.length}`);
    assert(tagged[0] === 0x09, 'missing 0x09 header');
    assert(
      Buffer.compare(
        Buffer.from(falcon.toWirePublicKey(tagged)),
        Buffer.from(keyPair.publicKey),
      ) === 0,
      'round-trip mismatch',
    );
  });
  check('a tagged 897-byte key is rejected as a wire key', () =>
    assertThrows(
      () => falcon.assertWirePublicKey(falcon.toReferencePublicKey(keyPair.publicKey)),
      /strip the leading 0x09/,
    ),
  );
  check('a wrong header byte is rejected', () => {
    const bad = falcon.toReferencePublicKey(keyPair.publicKey);
    bad[0] = 0x08;
    assertThrows(() => falcon.toWirePublicKey(bad), /expected reference header/);
  });

  console.log('\nAddress derivation');
  check('address is 21 bytes prefixed 0x41 and base58 starts with T', () => {
    const address = falcon.deriveAddress(keyPair.publicKey);
    assert(address.hex.length === 42, `hex length ${address.hex.length}`);
    assert(address.hex.startsWith('41'), `prefix ${address.hex.slice(0, 2)}`);
    assert(address.base58.startsWith('T'), `base58 ${address.base58}`);
  });
  check('address hashes untagged h, not the tagged key', () => {
    const expected = Buffer.from(keccak_256(keyPair.publicKey).subarray(12, 32)).toString('hex');
    const tagged = Buffer.from(
      keccak_256(falcon.toReferencePublicKey(keyPair.publicKey)).subarray(12, 32),
    ).toString('hex');
    const actual = falcon.deriveAddress(keyPair.publicKey).hex.slice(2);
    assert(actual === expected, 'address does not match keccak256(h)[12..32]');
    assert(actual !== tagged, 'address must not hash the 0x09-tagged key');
  });

  console.log('\nSignature (transaction wire form)');
  const signature = falcon.sign(message, keyPair.secretKey);
  check('headed signature carries the 0x39 header', () =>
    assert(signature[0] === 0x39, `first byte 0x${signature[0]?.toString(16)}`),
  );
  check('headed signature is within 617..667 bytes', () =>
    assert(falcon.isWireSignatureLength(signature.length), `length ${signature.length}`),
  );
  check('signature verifies against the wire public key', () =>
    assert(falcon.verify(signature, message, keyPair.publicKey), 'verify failed'),
  );
  check('signature does not verify against a different message', () => {
    const other = new Uint8Array(32).fill(0xcd);
    assert(!falcon.verify(signature, other, keyPair.publicKey), 'verify should fail');
  });
  check('resampling reaches the length window across many signatures', () => {
    const lengths = new Set<number>();
    for (let i = 0; i < 24; i++) {
      lengths.add(falcon.sign(message, keyPair.secretKey).length);
    }
    for (const length of lengths) {
      assert(falcon.isWireSignatureLength(length), `out-of-range length ${length}`);
    }
    console.log(`       observed lengths: ${[...lengths].sort((a, b) => a - b).join(', ')}`);
  });

  console.log('\nSignature (TVM precompile slot — a different encoding)');
  check('slot is exactly 666 bytes and headerless', () => {
    const slot = falcon.toPrecompileSlot(signature);
    assert(slot.length === falcon.PRECOMPILE_SIGNATURE_SLOT_BYTES, `slot length ${slot.length}`);
    assert(slot[0] === signature[1], 'slot must start at salt, not the header');
  });
  check('slot zero-pads the tail', () => {
    const slot = falcon.toPrecompileSlot(signature);
    const padding = slot.length - (signature.length - 1);
    assert(padding >= 0, 'signature longer than slot');
    for (let i = signature.length - 1; i < slot.length; i++) {
      assert(slot[i] === 0, `non-zero padding at ${i}`);
    }
  });
  check('slot round-trips back to the headed signature', () => {
    const recovered = falcon.fromPrecompileSlot(falcon.toPrecompileSlot(signature));
    assert(
      Buffer.compare(Buffer.from(recovered), Buffer.from(signature)) === 0,
      `recovered ${recovered.length} vs original ${signature.length}`,
    );
  });
  check('recovered slot signature still verifies', () => {
    const recovered = falcon.fromPrecompileSlot(falcon.toPrecompileSlot(signature));
    assert(falcon.verify(recovered, message, keyPair.publicKey), 'verify failed');
  });
  check('the two signature encodings are not interchangeable', () => {
    const slot = falcon.toPrecompileSlot(signature);
    assert(
      !falcon.verify(slot, message, keyPair.publicKey),
      'a headerless slot must not verify as a headed signature',
    );
  });

  console.log(
    failures === 0 ? '\nAll encoding checks passed. ✅' : `\n${failures} check(s) failed. ❌`,
  );
  if (failures > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
