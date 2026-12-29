/**
 * Offline checks for the attestation format in `src/pq/attestation.ts`.
 *
 * Stands in for Turnkey's enclave with a local ed25519 key, so this needs no
 * credentials, no funds and no network. Run it before spending devnet SOL.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { PublicKey } from '@solana/web3.js';

import {
  buildAttestation,
  canonicalPayload,
  commitToPublicKey,
  decodeOnChainRecord,
  encodeOnChainRecord,
  verifyProofOfPossession,
} from './pq/attestation';
import type { AttestationBundle } from './pq/attestation';
import { DEFAULT_SCHEME, requireScheme } from './pq/schemes';

let failures = 0;

function check(name: string, assertion: () => boolean | void) {
  try {
    if (assertion() === false) throw new Error('check returned false');
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failures++;
    console.log(`  ❌ ${name}\n       ${(error as Error).message}`);
  }
}

function main() {
  const scheme = requireScheme(process.env.PQ_SCHEME ?? DEFAULT_SCHEME);
  console.log(`Attestation format checks (${scheme.id})\n`);

  // Stand-ins for Turnkey's ed25519 account and the PQ key.
  // An ed25519 secret key is just 32 random bytes, so we avoid the library's
  // keygen helper — it has been renamed across @noble/curves versions.
  const ed25519Secret = crypto.getRandomValues(new Uint8Array(32));
  const account = new PublicKey(ed25519.getPublicKey(ed25519Secret)).toBase58();
  const pq = scheme.signer.keygen();

  const attestation = buildAttestation({
    scheme: scheme.id,
    account,
    pqPublicKey: pq.publicKey,
  });
  const payload = canonicalPayload(attestation);
  const pqSignature = scheme.signer.sign(payload, pq.secretKey);
  const ed25519Signature = ed25519.sign(payload, ed25519Secret);

  const bundle: AttestationBundle = {
    attestation,
    publicKey: bytesToHex(pq.publicKey),
    pqSignature: bytesToHex(pqSignature),
    ed25519Signature: bytesToHex(ed25519Signature),
  };

  console.log('Canonical payload');
  check(
    'payload is deterministic for the same attestation',
    () => Buffer.compare(Buffer.from(canonicalPayload(attestation)), Buffer.from(payload)) === 0,
  );
  check('changing the commitment changes the payload', () => {
    const altered = { ...attestation, publicKeyCommitment: '00'.repeat(32) };
    return Buffer.compare(Buffer.from(canonicalPayload(altered)), Buffer.from(payload)) !== 0;
  });
  check('changing the account changes the payload', () => {
    const altered = {
      ...attestation,
      account: new PublicKey(
        ed25519.getPublicKey(crypto.getRandomValues(new Uint8Array(32))),
      ).toBase58(),
    };
    return Buffer.compare(Buffer.from(canonicalPayload(altered)), Buffer.from(payload)) !== 0;
  });

  console.log('\nSignatures');
  check('ed25519 signature verifies for the account', () =>
    ed25519.verify(ed25519Signature, payload, new PublicKey(account).toBytes()),
  );
  check('PQ proof of possession verifies', () => verifyProofOfPossession(bundle));
  check('a bundle whose public key does not match the commitment is rejected', () => {
    const other = scheme.signer.keygen();
    return !verifyProofOfPossession({
      ...bundle,
      publicKey: bytesToHex(other.publicKey),
    });
  });
  check('a PQ signature over a different payload is rejected', () => {
    const other = buildAttestation({
      scheme: scheme.id,
      account,
      pqPublicKey: pq.publicKey,
    });
    return !scheme.signer.verify(pqSignature, canonicalPayload(other), pq.publicKey);
  });

  console.log('\nOn-chain record');
  const record = encodeOnChainRecord(attestation, ed25519Signature);
  check('record round-trips through encode/decode', () => {
    const decoded = decodeOnChainRecord(record);
    return (
      JSON.stringify(decoded.attestation) === JSON.stringify(attestation) &&
      Buffer.compare(Buffer.from(decoded.ed25519Signature), Buffer.from(ed25519Signature)) === 0
    );
  });
  check('record omits the PQ public key and signature', () => {
    const decoded = Buffer.from(record, 'base64').toString('utf8');
    return (
      !decoded.includes(bytesToHex(pq.publicKey)) && !decoded.includes(bytesToHex(pqSignature))
    );
  });
  check(
    'record carries only a 32-byte commitment to the key',
    () => hexToBytes(decodeOnChainRecord(record).attestation.publicKeyCommitment).length === 32,
  );
  check('a record with the wrong domain is rejected', () => {
    const tampered = Buffer.from(
      Buffer.from(record, 'base64')
        .toString('utf8')
        .replace('solana-pq-attestation-v1', 'something-else-entirely'),
      'utf8',
    ).toString('base64');
    try {
      decodeOnChainRecord(tampered);
      return false;
    } catch {
      return true;
    }
  });
  check(
    'commitment is sha256 of the public key',
    () => commitToPublicKey(pq.publicKey) === attestation.publicKeyCommitment,
  );

  console.log(
    failures === 0 ? '\nAll attestation checks passed. ✅' : `\n${failures} check(s) failed. ❌`,
  );
  if (failures > 0) process.exitCode = 1;
}

main();
