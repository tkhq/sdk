import { test } from "node:test";
import assert from "node:assert/strict";
import { ethers } from "ethers";
import { parseAmount, parseArgs } from "../src/core/cli";

test("defaults: all chains, not a dry run", () => {
  const options = parseArgs([]);
  assert.deepEqual(options.chains, ["evm", "bitcoin", "solana"]);
  assert.equal(options.dryRun, false);
  assert.equal(options.chainsGiven, false);
});

test("--chains and --confirm in both forms", () => {
  assert.deepEqual(parseArgs(["--chains", "evm,bitcoin"]).chains, [
    "evm",
    "bitcoin",
  ]);
  assert.equal(parseArgs(["--chains=solana"]).chainsGiven, true);
  assert.equal(parseArgs(["--confirm", "EXIT"]).confirm, "EXIT");
  assert.equal(parseArgs(["--confirm=EXIT"]).confirm, "EXIT");
});

test("unknown chains and flags are rejected", () => {
  assert.throws(() => parseArgs(["--chains", "dogecoin"]), /Unknown chain/);
  assert.throws(() => parseArgs(["--yes"]), /Unknown argument/);
  assert.throws(() => parseArgs(["--chains"]), /needs a value/);
});

test("amount errors name the variable", () => {
  assert.equal(
    parseAmount("FUND_EVM_ETH", "0.5", ethers.parseEther),
    5n * 10n ** 17n,
  );
  assert.throws(
    () => parseAmount("FUND_EVM_ETH", "abc", ethers.parseEther),
    /FUND_EVM_ETH="abc"/,
  );
  assert.throws(
    () => parseAmount("FUND_EVM_ETH", "-1", ethers.parseEther),
    /FUND_EVM_ETH/,
  );
});

test("a chain named twice runs once", () => {
  assert.deepEqual(parseArgs(["--chains", "evm,EVM, evm,bitcoin"]).chains, [
    "evm",
    "bitcoin",
  ]);
});
