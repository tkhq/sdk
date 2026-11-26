import { isAddress } from "viem";
import { createScreeningClient, printScreen } from "./screening";

// Screen an address without signing anything: `pnpm screen <address>`
const [address] = process.argv.slice(2);

async function main() {
  if (!address || !isAddress(address)) {
    console.error("Usage: pnpm screen <address>");
    process.exit(1);
  }

  const screener = createScreeningClient();
  const screen = await screener.screenAddress({ address, chain: "base" });
  printScreen(screen);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
