import { test } from "node:test";
import assert from "node:assert/strict";
import { checkAccountAddresses } from "../src/core/inspect";
import {
  BITCOIN_NETWORKS,
  EVM_NETWORKS,
  SOLANA_NETWORKS,
} from "../src/core/config";
import { P2TR, P2WPKH } from "../chains/bitcoin/test/fixtures";

test("account addresses must come back in the requested formats and order", () => {
  const networks = {
    evm: EVM_NETWORKS["base-sepolia"]!,
    bitcoin: BITCOIN_NETWORKS["signet"]!,
    solana: SOLANA_NETWORKS["devnet"]!,
  };
  const evm = "0x000000000000000000000000000000000000dEaD";
  const solana = "11111111111111111111111111111111";
  assert.equal(
    checkAccountAddresses({ evm, bitcoin: P2WPKH, solana }, networks),
    true,
  );
  assert.equal(
    checkAccountAddresses({ evm: P2WPKH, bitcoin: evm, solana }, networks),
    false,
  );
  assert.equal(
    checkAccountAddresses({ evm, bitcoin: P2TR, solana }, networks),
    false,
  );
});
