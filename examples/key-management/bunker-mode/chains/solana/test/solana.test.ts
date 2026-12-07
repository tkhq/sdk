import { test } from "node:test";
import assert from "node:assert/strict";
import { classifySolana, formatSol, parseSol } from "../src/solana";

test("Solana accounts are always reported as exposed", () => {
  assert.equal(classifySolana().exposed, true);
});

test("SOL amounts round-trip without floating point", () => {
  assert.equal(parseSol("0.000890880"), 890_880n);
  assert.equal(parseSol("1.5"), 1_500_000_000n);
  assert.equal(formatSol(1_500_000_000n), "1.500000000");
  assert.throws(() => parseSol("1.0000000001"));
  assert.throws(() => parseSol("-1"));
});
