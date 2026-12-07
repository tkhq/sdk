import { parseArgs as parse } from "node:util";

/** Flags shared by the btc:* commands. Unknown flags are an error. */
export function parseOperationalArgs(argv = process.argv.slice(2)) {
  const { values, positionals } = parse({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      wallet: { type: "string" },
      to: { type: "string", multiple: true },
      amount: { type: "string" },
      "fee-rate": { type: "string" },
      "max-fee": { type: "string" },
      user: { type: "string" },
      confirm: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
  });
  const walletId = values.wallet ?? positionals[0];
  if (!walletId) {
    throw new Error("Pass the wallet ID: --wallet <walletId>.");
  }
  return {
    walletId,
    to: values.to ?? [],
    amount: values.amount,
    feeRate: values["fee-rate"]
      ? positiveInt("--fee-rate", values["fee-rate"])
      : undefined,
    maxFee: values["max-fee"]
      ? positiveInt("--max-fee", values["max-fee"])
      : undefined,
    user: values.user,
    confirm: values.confirm,
    dryRun: values["dry-run"] ?? false,
    json: values.json ?? false,
  };
}

export function positiveInt(flag: string, value: string): number {
  if (!/^[1-9][0-9]*$/.test(value)) {
    throw new Error(`${flag} must be a positive whole number, got "${value}".`);
  }
  return Number(value);
}
