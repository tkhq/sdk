/**
 * Preflight: is TIP-899 actually usable on the node we are pointed at?
 *
 * TIP-899 is a Draft TIP. The code ships in PQ builds of java-tron, and each
 * scheme is additionally gated behind its own on-chain governance proposal, so
 * "the node understands PQ" and "the chain accepts PQ" are two separate facts.
 */
import { NILE_ENDPOINT, TronNode } from './tip899/node';
import { PRECOMPILES, SCHEME_CHAIN_PARAMETER } from './tip899/types';
import type { PQScheme } from './tip899/types';

async function main() {
  const endpoint = process.env.TRON_ENDPOINT ?? NILE_ENDPOINT;
  const node = new TronNode(endpoint);

  console.log(`Endpoint:     ${endpoint}`);
  const version = await node.codeVersion();
  console.log(`Code version: ${version ?? 'unknown'}`);
  if (version && !/PQ/i.test(version)) {
    console.log(
      '  ⚠️  This build has no PQ marker in its version string. A node without\n' +
        '      the TIP-899 code will ignore `pq_auth_sig` entirely.',
    );
  }

  console.log('\nScheme activation (on-chain governance):');
  const schemes: PQScheme[] = ['FN_DSA_512', 'ML_DSA_44'];
  const activated: Record<string, boolean> = {};
  for (const scheme of schemes) {
    activated[scheme] = await node.isSchemeActivated(scheme);
    console.log(
      `  ${scheme.padEnd(11)} ${activated[scheme] ? '✅ activated' : '❌ not activated'}` +
        `   (${SCHEME_CHAIN_PARAMETER[scheme]})`,
    );
  }

  console.log('\nTVM precompiles defined by TIP-899:');
  for (const [name, meta] of Object.entries(PRECOMPILES)) {
    console.log(`  ${meta.address}  ${name}`);
  }

  if (!activated['FN_DSA_512']) {
    console.log(
      '\nFN_DSA_512 is not activated here, so the rest of this example cannot\n' +
        'broadcast. Point TRON_ENDPOINT at a chain where the ALLOW_FN_DSA_512\n' +
        'proposal has passed (Nile testnet, at the time of writing).',
    );
    process.exitCode = 1;
    return;
  }
  console.log('\nFN_DSA_512 is live here — you can run the rest of the example. ✅');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
