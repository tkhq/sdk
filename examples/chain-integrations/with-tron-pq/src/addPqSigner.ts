/**
 * Step 1 of the migration: authorize a post-quantum co-signer.
 *
 * We rewrite the account's permissions so that:
 *
 *   owner  permission -> threshold 1, keys: [Turnkey ECDSA]          (recovery)
 *   active permission -> threshold 2, keys: [Turnkey ECDSA, Falcon]  (2-of-2)
 *
 * Leaving the owner permission as the Turnkey key alone is deliberate. The owner
 * permission can always rewrite the active permission, so if the software-held
 * Falcon key is lost the account is still recoverable with Turnkey alone. Making
 * the *owner* permission 2-of-2 would brick the account on PQ key loss.
 *
 * This transaction is authorized by the owner permission, so it is signed with
 * Turnkey's ECDSA key only — the PQ key is not yet authorized when we send it.
 */
import bs58check from 'bs58check';

import * as keystore from './tip899/keystore';
import { NILE_ENDPOINT, TronNode } from './tip899/node';
import { requireEnv, signWithTurnkey } from './turnkey';

/**
 * Operations bitmap for the active permission: the full set of contract types a
 * normal account may call, as used by TRON's own multi-sig documentation.
 */
const ALL_OPERATIONS = '7fff1fc0033e0300000000000000000000000000000000000000000000000000';

/** Active permission ids start at 2; 0 is owner and 1 is witness. */
export const ACTIVE_PERMISSION_ID = 2;

function toHexAddress(base58: string): string {
  return Buffer.from(bs58check.decode(base58)).toString('hex');
}

async function main() {
  const endpoint = process.env.TRON_ENDPOINT ?? NILE_ENDPOINT;
  const node = new TronNode(endpoint);
  const turnkeyAddress = requireEnv('TRON_ADDRESS');

  if (!(await node.isSchemeActivated('FN_DSA_512'))) {
    throw new Error('FN_DSA_512 is not activated on this chain — run `pnpm run check-network`');
  }

  const pqKey = keystore.loadWithAddress();
  const turnkeyHex = toHexAddress(turnkeyAddress);

  console.log('Authorizing a post-quantum co-signer\n');
  console.log(`  Turnkey (ECDSA) : ${turnkeyAddress}`);
  console.log(`  Falcon-512 (PQ) : ${pqKey.address.base58}`);
  console.log(
    `\n  owner  permission -> threshold 1 of [Turnkey]` +
      `\n  active permission -> threshold 2 of [Turnkey, Falcon-512]  (id ${ACTIVE_PERMISSION_ID})\n`,
  );

  const unsigned = await node.createAccountPermissionUpdate({
    owner_address: turnkeyHex,
    owner: {
      type: 0,
      permission_name: 'owner',
      threshold: 1,
      keys: [{ address: turnkeyHex, weight: 1 }],
    },
    actives: [
      {
        type: 2,
        permission_name: 'active-hybrid-pq',
        threshold: 2,
        operations: ALL_OPERATIONS,
        // TIP-899: "AccountPermissionUpdateActuator accepts PQ-derived
        // addresses as Key entries". A PQ key is an ordinary 21-byte address
        // here — nothing in the permission structure changes.
        keys: [
          { address: turnkeyHex, weight: 1 },
          { address: pqKey.address.hex, weight: 1 },
        ],
      },
    ],
  });

  const signature = await signWithTurnkey({
    rawDataHex: unsigned.raw_data_hex,
    signWith: turnkeyAddress,
  });

  const result = await node.broadcast({ ...unsigned, signature: [signature] });
  if (result.result !== true) {
    throw new Error(`broadcast rejected: ${result.code ?? 'unknown'} — ${result.message ?? ''}`);
  }

  console.log('Permissions updated! 🎉');
  console.log(`  https://nile.tronscan.org/#/transaction/${unsigned.txID}`);
  console.log(
    `\nTransfers sent with Permission_id ${ACTIVE_PERMISSION_ID} now need both\n` +
      'signatures. Run `pnpm run hybrid-transfer` next.',
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
