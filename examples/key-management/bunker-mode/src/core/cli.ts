import { CHAINS, type Chain } from "./config";

export type CliOptions = {
  dryRun: boolean;
  chains: Chain[];
  /** Whether --chains was passed (create-bunker always makes all three). */
  chainsGiven: boolean;
  confirm: string | undefined;
};

/**
 * Tiny flag parser so the scripts have no extra dependencies.
 *   --dry-run            print what would be sent, make no Turnkey writes
 *   --chains evm,bitcoin limit a script to some chains (default: all)
 *   --confirm EXIT       skip the interactive confirmation in `exit`
 */
export function parseArgs(argv: string[] = process.argv.slice(2)): CliOptions {
  const options: CliOptions = {
    dryRun: false,
    chains: [...CHAINS],
    chainsGiven: false,
    confirm: undefined,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--chains" || arg?.startsWith("--chains=")) {
      const value = arg === "--chains" ? argv[++i] : arg.slice(9);
      options.chains = parseChains(value);
      options.chainsGiven = true;
    } else if (arg === "--confirm" || arg?.startsWith("--confirm=")) {
      options.confirm = arg === "--confirm" ? argv[++i] : arg.slice(10);
    } else {
      throw new Error(
        `Unknown argument: ${arg}. Valid flags: --dry-run, --chains, --confirm`,
      );
    }
  }
  return options;
}

export function parseChains(value: string | undefined): Chain[] {
  if (!value) throw new Error("--chains needs a value, e.g. evm,bitcoin");
  // Each chain once: "evm,evm" must not run the EVM exit twice.
  const chains = [
    ...new Set(value.split(",").map((c) => c.trim().toLowerCase())),
  ];
  for (const chain of chains) {
    if (!(CHAINS as readonly string[]).includes(chain)) {
      throw new Error(
        `Unknown chain "${chain}". Valid values: ${CHAINS.join(", ")}`,
      );
    }
  }
  return chains as Chain[];
}

export function heading(text: string): void {
  console.log(`\n=== ${text} ===`);
}

/** Print a request body in dry-run mode, with BigInts made readable. */
export function printBody(label: string, body: unknown): void {
  console.log(`\n[dry-run] ${label}:`);
  console.log(
    JSON.stringify(
      body,
      (_key, value) => (typeof value === "bigint" ? value.toString() : value),
      2,
    ),
  );
}

/** Runs a script's main function and turns failures into readable messages. */
export function run(main: () => Promise<void>): void {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${message}`);
    if (/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT/.test(message)) {
      console.error(
        "A network request failed. Check BASE_URL, the RPC URLs and your connection.",
      );
    }
    process.exit(1);
  });
}

/** Parses a decimal amount from an env var, naming the variable on failure. */
export function parseAmount(
  envName: string,
  value: string,
  parse: (v: string) => bigint,
): bigint {
  try {
    const amount = parse(value);
    if (amount < 0n) throw new Error("negative");
    return amount;
  } catch {
    throw new Error(`${envName}="${value}" is not a valid amount.`);
  }
}
