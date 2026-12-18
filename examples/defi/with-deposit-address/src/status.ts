import { C, chainName, DELEGATED_TAG, header, isSolana, usd } from "./common";
import { INPUT_CHAINS } from "./config";
import { errorMessage, holdings, openCustomer } from "./delegated";

// Read-only: shows the customer's sub-org, its wallet addresses, and the
// stablecoin balances in each wallet. Nothing is signed except read requests.
async function main() {
  header("Customer status", DELEGATED_TAG);
  const {
    client,
    subOrgId,
    customer: c,
    lists: { inputs },
  } = await openCustomer("DELEGATED");

  console.log(`🏢 Customer sub-org  ${subOrgId}`);
  console.log(`📬 Deposit wallet    EVM     ${c.depositEvm}`);
  console.log(`                     Solana  ${c.depositSol}`);
  console.log(`🏦 Settlement wallet EVM     ${c.settlementEvm}`);
  console.log(`                     Solana  ${c.settlementSol}`);

  for (const [label, evm, sol] of [
    ["Deposit wallet", c.depositEvm, c.depositSol],
    ["Settlement wallet", c.settlementEvm, c.settlementSol],
  ] as const) {
    console.log(`\n💰 ${label} stablecoins:`);
    let total = 0;
    let any = false;
    for (const caip2 of INPUT_CHAINS) {
      const address = isSolana(caip2) ? sol : evm;
      try {
        const found = await holdings(client, subOrgId, address, caip2, inputs);
        for (const h of found) {
          any = true;
          total += h.usd;
          console.log(
            `   ${usd(h.usd).padStart(10)}  ${h.asset.symbol} on ${chainName(h.asset.caip2)}`,
          );
        }
      } catch (error) {
        console.log(
          `${C.dim}   ${chainName(caip2)}: balance read failed (${errorMessage(error)})${C.reset}`,
        );
      }
    }
    console.log(
      any
        ? `   ${C.bold}${usd(total).padStart(10)}  total${C.reset}`
        : "   (none)",
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
