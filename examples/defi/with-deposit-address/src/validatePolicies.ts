import { C, chainName, DELEGATED_TAG, header, isSolana } from "./common";
import { MAX_SLIPPAGE_BPS, SLIPPAGE_BPS } from "./config";
import {
  type Asset,
  errorMessage,
  isPolicyDenial,
  openCustomer,
  sameAsset,
  sendEvm,
} from "./delegated";

// Signed by the platform's delegated key: tries things the policies must deny,
// plus requests they must allow. Only the policy engine's own denial counts as
// "denied", so a request that failed for another reason can't pass by accident.
// Every attempt is tiny (one base unit) or a quote, which moves nothing.

const ELSEWHERE = "0x000000000000000000000000000000000000dEaD";
const WETH_BASE =
  "eip155:8453/erc20:0x4200000000000000000000000000000000000006";

type Outcome = "allowed" | "denied" | "error";
type Check = { label: string; expect: Outcome; run: () => Promise<unknown> };

async function main() {
  header("Validate the delegated user's policies", DELEGATED_TAG);
  const {
    client,
    subOrgId,
    customer: c,
    lists,
  } = await openCustomer("DELEGATED");

  const settle = lists.settlement;
  const evmOthers = lists.inputs.filter(
    (a) => !isSolana(a.caip19) && !sameAsset(a.caip19, settle.caip19),
  );
  // Another stablecoin on the settlement chain (e.g. USDT on Base), so the
  // swap checks have a valid pair to quote, and a third one to try converting
  // into instead of the settlement asset.
  const onSettleChain = evmOthers.filter((a) => a.caip2 === settle.caip2);
  const other =
    onSettleChain.find((a) => a.symbol === "USDT") ??
    onSettleChain[0] ??
    evmOthers[0];
  const third = evmOthers.find((a) => a !== other);
  const solanaInputs = lists.inputs.filter((a) => isSolana(a.caip19));
  const sol = solanaInputs.find((a) => a.symbol === "USDC") ?? solanaInputs[0];

  // A 1-unit quote from `signWith`; nothing executes.
  const quote =
    (
      signWith: string,
      from: Asset | string,
      to: Asset | string,
      extra: { slippageBps?: string; destinationAddress?: string } = {},
    ) =>
    () =>
      client.createSwapQuote({
        organizationId: subOrgId,
        signWith,
        inputToken: typeof from === "string" ? from : from.caip19,
        outputToken: typeof to === "string" ? to : to.caip19,
        inputAmount: "1000000",
        slippageBps: SLIPPAGE_BPS,
        ...extra,
      });
  const tooMuchSlippage = String(MAX_SLIPPAGE_BPS + 400);

  const checks: (Check | false | undefined)[] = [
    {
      label:
        "Send from the settlement wallet (the platform has no rights there)",
      expect: "denied",
      run: () =>
        sendEvm(client, subOrgId, c.settlementEvm, settle, c.depositEvm, 1n),
    },
    {
      label:
        "Send from the settlement wallet to itself (sweeps must come from the deposit wallet)",
      expect: "denied",
      run: () =>
        sendEvm(client, subOrgId, c.settlementEvm, settle, c.settlementEvm, 1n),
    },
    {
      label: `Sweep ${settle.symbol} from the deposit wallet to an address other than the settlement wallet`,
      expect: "denied",
      run: () => sendEvm(client, subOrgId, c.depositEvm, settle, ELSEWHERE, 1n),
    },
    other && {
      label: `Sweep ${other.symbol} on ${chainName(other.caip2)} unconverted (only ${settle.symbol} on ${chainName(settle.caip2)} can be swept)`,
      expect: "denied",
      run: () =>
        sendEvm(client, subOrgId, c.depositEvm, other, c.settlementEvm, 1n),
    },
    other && {
      label: `Swap into a non-stablecoin (${other.symbol} → WETH on Base)`,
      expect: "denied",
      run: quote(c.depositEvm, other, WETH_BASE),
    },
    other &&
      third && {
        label: `Convert into something other than the settlement asset (${other.symbol} → ${third.symbol} on ${chainName(third.caip2)})`,
        expect: "denied",
        run: quote(c.depositEvm, other, third),
      },
    other && {
      label: `Swap above the slippage cap (${other.symbol} → ${settle.symbol}, ${tooMuchSlippage} bps)`,
      expect: "denied",
      run: quote(c.depositEvm, other, settle, { slippageBps: tooMuchSlippage }),
    },
    other && {
      label: `Swap quote signed from the settlement wallet (${other.symbol} → ${settle.symbol})`,
      expect: "denied",
      run: quote(c.settlementEvm, other, settle),
    },
    sol && {
      label:
        "Solana → EVM swap to an address that isn't the deposit wallet's EVM address",
      expect: "denied",
      run: quote(c.depositSol, sol, settle, { destinationAddress: ELSEWHERE }),
    },
    // Controls: requests the policies must allow. Without them, a denial above
    // could just mean a policy reads a field that doesn't exist. The EVM one
    // names no destination, so it also shows that an omitted destination
    // matches the EVM policies' `destination_address == ''`.
    other && {
      label: `Control: convert ${other.symbol} on ${chainName(other.caip2)} → ${settle.symbol} on ${chainName(settle.caip2)}, from the deposit wallet`,
      expect: "allowed",
      run: quote(c.depositEvm, other, settle),
    },
    sol && {
      label: `Control: convert Solana ${sol.symbol} → ${settle.symbol} on ${chainName(settle.caip2)}, to the deposit wallet's EVM address`,
      expect: "allowed",
      run: quote(c.depositSol, sol, settle, {
        destinationAddress: c.depositEvm,
      }),
    },
  ];

  let failures = 0;
  for (const check of checks.filter((x): x is Check => !!x)) {
    let outcome: Outcome = "allowed";
    let detail = "";
    try {
      await check.run();
    } catch (error) {
      outcome = isPolicyDenial(error) ? "denied" : "error";
      detail = errorMessage(error);
    }
    // A control that passed the policy but failed later (e.g. no balance for a
    // quote) still shows the policy allowed it.
    const ok =
      outcome === check.expect ||
      (check.expect === "allowed" && outcome === "error");
    if (!ok) failures += 1;
    const mark = ok ? `${C.green}✓${C.reset}` : `${C.red}✗${C.reset}`;
    console.log(
      `${mark} ${check.label}: ${outcome}${ok ? "" : ` (expected ${check.expect})`}`,
    );
    if (detail) console.log(`    ${C.dim}${detail.slice(0, 300)}${C.reset}`);
  }

  console.log(
    failures === 0
      ? `\n✅ All checks match the policies.`
      : `\n${C.red}${failures} check(s) did not match.${C.reset}`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
