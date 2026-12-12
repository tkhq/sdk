import {
  ask,
  chainName,
  chainSlug,
  header,
  isSolana,
  toRaw,
  txLink,
  USER_TAG,
} from "./common";
import type { Caip2 } from "./config";
import { holdings, openCustomer, sendEvm, sendSolana } from "./delegated";

// Signed by the customer's own root key: moves a stablecoin out of the
// settlement wallet. By default it goes to the deposit wallet, which is a quick
// way to show a deposit arriving. Given a `to`, it's how the customer pays out
// (and how you clean up after the demo).
//
// Usage: pnpm customer-send [amount] [asset] [to]
//   asset is SYMBOL-chain, e.g. USDC-base, USDT0-arbitrum, USDC-solana
async function main() {
  const [argAmount, argAsset, argTo] = process.argv.slice(2);

  header("Customer send", USER_TAG);
  const {
    client,
    subOrgId,
    customer: c,
    lists: { inputs },
  } = await openCustomer("CUSTOMER");

  const spec = (argAsset ?? (await ask("Asset (SYMBOL-chain)", "USDC-base")))
    .trim()
    .toLowerCase();
  const asset = inputs.find(
    (a) => `${a.symbol}-${chainSlug(a.caip2)}`.toLowerCase() === spec,
  );
  if (!asset) {
    throw new Error(
      `"${spec}" isn't a supported asset. Options: ${inputs.map((a) => `${a.symbol}-${chainSlug(a.caip2)}`).join(", ")}`,
    );
  }

  const solana = isSolana(asset.caip19);
  const from = solana ? c.settlementSol : c.settlementEvm;
  const to = argTo ?? (solana ? c.depositSol : c.depositEvm);
  const amountText = argAmount ?? (await ask(`Amount (${asset.symbol})`, "1"));
  const amount = toRaw(amountText, asset.decimals);

  const [held] = (
    await holdings(client, subOrgId, from, asset.caip2 as Caip2, [asset])
  ).filter((h) => h.asset.caip19 === asset.caip19);
  const available = held ? BigInt(held.balance.balance!) : 0n;
  if (amount <= 0n || amount > available) {
    throw new Error(
      `amount must be more than 0 and at most the settlement wallet's ${Number(available) / 10 ** asset.decimals} ${asset.symbol} on ${chainName(asset.caip2)}`,
    );
  }

  const destination =
    to === c.depositEvm || to === c.depositSol ? "the deposit wallet" : to;
  console.log(
    `💸 Sending ${amountText} ${asset.symbol} on ${chainName(asset.caip2)} from the settlement wallet to ${destination} (gas sponsored)…`,
  );

  const txHash = solana
    ? await sendSolana(
        client,
        subOrgId,
        from,
        asset,
        held?.balance.tokenProgram,
        to,
        amount,
      )
    : await sendEvm(client, subOrgId, from, asset, to, amount);

  console.log(`✅ Sent\n   ${txLink(asset.caip2, txHash)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
