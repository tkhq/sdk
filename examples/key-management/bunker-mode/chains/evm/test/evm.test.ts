import { test } from "node:test";
import assert from "node:assert/strict";
import { ethers } from "ethers";
import { buildSweepCalls, classifyEvm } from "../src/evm";

test("EVM: a fresh account (nonce 0, no code) is not exposed", () => {
  assert.equal(classifyEvm({ nonce: 0, code: "0x" }).exposed, false);
});

test("EVM: any sent transaction exposes the account", () => {
  assert.equal(classifyEvm({ nonce: 1, code: "0x" }).exposed, true);
});

test("EVM: an EIP-7702 delegation exposes the account even at nonce 0", () => {
  const result = classifyEvm({ nonce: 0, code: "0xef0100" + "ab".repeat(20) });
  assert.equal(result.exposed, true);
  assert.match(result.reasons.join(), /7702/);
});

test("EVM: always warns that offchain signatures can't be seen onchain", () => {
  assert.match(
    classifyEvm({ nonce: 0, code: "0x" }).notes.join(),
    /Offchain signatures/,
  );
});

test("EVM sweep moves every token and the full ETH balance when sponsored", () => {
  const to = "0x000000000000000000000000000000000000dEaD";
  const calls = buildSweepCalls({
    destination: to,
    wei: 10n ** 18n,
    tokens: [
      {
        address: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
        balance: 5_000_000n,
      },
      { address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", balance: 0n },
    ],
  });
  assert.equal(calls.length, 2, "zero-balance tokens are skipped");
  const decoded = new ethers.Interface([
    "function transfer(address,uint256)",
  ]).decodeFunctionData("transfer", calls[0]!.data!);
  assert.equal(decoded[0], ethers.getAddress(to));
  assert.equal(decoded[1], 5_000_000n);
  assert.deepEqual(calls[1], {
    to: ethers.getAddress(to),
    value: (10n ** 18n).toString(),
  });
});

test("EVM sweep rejects a malformed destination", () => {
  assert.throws(() =>
    buildSweepCalls({
      destination: "0x1234",
      wei: 1n,
      tokens: [],
    }),
  );
});
