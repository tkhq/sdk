import { createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { mainnet } from "viem/chains";
import { ETHEREUM_PRIVATE_KEY } from "./constants";

// Mocks a browser wallet: `window.ethereum` signs with `privateKey`, or with the
// key in `constants.ts` if you don't pass one.
//
// Usage: Jest gives each test file its own globals, so calling this
// once per file is enough.
export function setupEthereumMock(privateKey: Hex = ETHEREUM_PRIVATE_KEY) {
  const account = privateKeyToAccount(privateKey);

  const client = createWalletClient({
    account,
    chain: mainnet,
    transport: http(),
  });

  const request = async ({
    method,
    params,
  }: {
    method: string;
    params: any[];
  }) => {
    if (method === "personal_sign") {
      const signature = await client.signMessage({ message: params[0] });
      return signature;
    }
    if (method === "eth_requestAccounts") {
      return [account.address];
    }
    return null;
  };

  // Mock `window.ethereum`
  (global as any).window = {
    ethereum: {
      request,
    },
  };
}
