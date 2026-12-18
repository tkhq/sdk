/**
 * Generate the Falcon-512 key that will act as the post-quantum co-signer and
 * print the TRON address TIP-899 derives from it.
 */
import * as falcon from './tip899/falcon';
import * as keystore from './tip899/keystore';

async function main() {
  const keyPair = falcon.generateKeyPair();
  const address = falcon.deriveAddress(keyPair.publicKey);

  keystore.save(keyPair);

  console.log('Falcon-512 (FN_DSA_512) key generated 🔐\n');
  console.log(`  wire public key : ${keyPair.publicKey.length} bytes (untagged h)`);
  console.log(`  secret key      : ${keyPair.secretKey.length} bytes`);
  console.log(`  PQ address      : ${address.base58}`);
  console.log(`  PQ address (hex): ${address.hex}`);
  console.log(`\n  saved to        : ${keystore.keyPath()}`);
  console.log(
    "\nThis key is held in plain software — Turnkey's enclaves do not sign Falcon.\n" +
      "It is a demo key for testnet. See the README's 'What this does not do'.",
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
