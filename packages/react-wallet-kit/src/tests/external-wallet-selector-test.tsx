/** @jest-environment jsdom */

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TextDecoder, TextEncoder } from "util";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import type { Chain, WalletInterfaceType } from "@turnkey/core";
import { WalletSelectorMode } from "../types/base";

type Selector =
  typeof import("../components/auth/wallet/ExternalWalletSelector").ExternalWalletSelector;

const mockPushPage = jest.fn<(page: { key: string }) => void>();
const mockDisconnect = jest.fn(async () => {});
let mockProviders: unknown[] = [];

jest.mock("../providers/modal/Hook", () => ({
  useModal: () => ({
    pushPage: mockPushPage,
    popPage: jest.fn(),
    closeModal: jest.fn(),
    isMobile: false,
  }),
}));

jest.mock("../providers/client/Hook", () => ({
  useTurnkey: () => ({
    walletProviders: mockProviders,
    wallets: [],
    loginOrSignupWithWallet: jest.fn(),
    connectWalletAccount: jest.fn(),
    disconnectWalletAccount: mockDisconnect,
  }),
}));

const provider = (
  name: string,
  interfaceType: `${WalletInterfaceType}`,
  namespace: `${Chain}` = "ethereum",
  connectedAddresses: string[] = [],
) => ({
  interfaceType,
  chainInfo: { namespace },
  info: { name },
  connectedAddresses,
});

const walletConnect = (namespace?: `${Chain}`, connected?: string[]) =>
  provider("WalletConnect", "wallet_connect", namespace, connected);

describe("ExternalWalletSelector with a single provider group", () => {
  let ExternalWalletSelector: Selector;
  let root: Root;

  // jsdom has no TextEncoder, and @turnkey/core needs one as it loads.
  beforeAll(async () => {
    Object.assign(globalThis, { TextDecoder, TextEncoder });
    ({ ExternalWalletSelector } = await import(
      "../components/auth/wallet/ExternalWalletSelector"
    ));
  });

  // The only group is selected on mount, without a click.
  const open = async (selector: ReactElement) => {
    await act(async () => root.render(selector));
    return mockPushPage.mock.calls.map(([page]) => page.key);
  };
  const openAuth = () =>
    open(<ExternalWalletSelector mode={WalletSelectorMode.Auth} />);

  beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    jest.clearAllMocks();
    root = createRoot(document.createElement("div"));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
  });

  it("opens the WalletConnect flow when one chain is configured", async () => {
    mockProviders = [walletConnect()];
    expect(await openAuth()).toEqual(["WalletConnect"]);
  });

  it("opens the WalletConnect flow when several chains are configured", async () => {
    mockProviders = [walletConnect(), walletConnect("solana")];
    expect(await openAuth()).toEqual(["WalletConnect"]);
  });

  it("still logs in directly with a single-chain injected wallet", async () => {
    mockProviders = [provider("MetaMask", "ethereum")];
    expect(await openAuth()).toEqual(["Wallet Login/Signup"]);
  });

  it("still offers to disconnect a connected single-chain WalletConnect wallet", async () => {
    mockProviders = [walletConnect("ethereum", ["0xabc"])];
    const pages = await open(
      <ExternalWalletSelector
        mode={WalletSelectorMode.Connect}
        onSuccess={() => {}}
      />,
    );
    expect(pages).toEqual(["Disconnect WalletConnect"]);
  });
});
