import {
  isValidSession,
  resolveRefreshStamper,
  SESSION_WARNING_THRESHOLD_MS,
  withTurnkeyErrorHandling,
  TURNKEY_OAUTH_REDIRECT_URL,
  generateChallengePair,
  exchangeCodeForToken,
  buildOAuthUrl,
  storePKCEVerifier,
  handlePKCEFlow,
  completeOAuthFlow,
  parseInAppBrowserResult,
  type TimerMap,
  clearKey,
  clearAll,
  setCappedTimeoutInMap,
  setTimeoutInMap,
  clearKeys,
  mergeWalletsWithoutDuplicates,
  useWalletProviderState,
  useDebouncedCallback,
} from "../utils";

import {
  getAuthProxyConfig,
  DEFAULT_SESSION_EXPIRATION_IN_SECONDS,
  type MfaContext,
  OtpType,
  TurnkeyClient,
  type AddOauthProviderParams,
  type AddPasskeyParams,
  type ClearSessionParams,
  type CompleteOauthParams,
  type CompleteOtpParams,
  type CreateApiKeyPairParams,
  type SignWithApiKeyParams,
  type CreatePasskeyParams,
  type CreatePasskeyResult,
  type CreateWalletAccountsParams,
  type CreateWalletParams,
  type DeleteSubOrganizationParams,
  type ExportBundle,
  type FetchOrCreateP256ApiKeyUserParams,
  type FetchOrCreatePoliciesParams,
  type FetchOrCreatePoliciesResult,
  type FetchPrivateKeysParams,
  type FetchUserParams,
  type FetchWalletAccountsParams,
  type FetchWalletsParams,
  type GetSessionParams,
  type InitOtpParams,
  type InitOtpResult,
  type WalletProvider,
  type LoginWithWalletParams,
  type SignUpWithWalletParams,
  type LoginOrSignupWithWalletParams,
  type BuildWalletLoginRequestParams,
  type BuildWalletLoginRequestResult,
  type SwitchWalletAccountChainParams,
  type ConnectedWallet,
  WalletSource,
  WalletInterfaceType,
  Chain,
  type LoginWithOauthParams,
  type LoginWithOtpParams,
  type LoginWithPasskeyParams,
  type LogoutParams,
  type RefreshSessionParams,
  type RemoveOauthProvidersParams,
  type RemovePasskeyParams,
  type RemoveUserEmailParams,
  type RemoveUserPhoneNumberParams,
  type SetActiveSessionParams,
  type EthSendErc20TransferParams,
  type EthSendTransactionParams,
  type SignMessageParams,
  type SignTransactionParams,
  type SignUpWithOauthParams,
  type SignUpWithOtpParams,
  type SignUpWithPasskeyParams,
  type StoreSessionParams,
  type UpdateUserEmailParams,
  type UpdateUserNameParams,
  type UpdateUserPhoneNumberParams,
  type VerifyOtpParams,
  type ExchangeOauth2CodeParams,
  type Wallet,
  type WalletAccount,
  type VerifyOtpResult,
  type CreateHttpClientParams,
  type TurnkeySDKClientBase,
  type FetchBootProofForAppProofParams,
  type VerifyAppProofsParams,
  type SignAndSendTransactionParams,
  type PollTransactionStatusParams,
  type SolSendTransactionParams,
  type OverrideApiKeyStamperParams,
  type OverridePasskeyStamperParams,
  type OverrideAttestedStamperParams,
  type DeleteApiKeyPairParams,
  buildSecondaryOauthProviders,
  applyPasskeyScope,
  resetPasskeyScope,
} from "@turnkey/core";
import {
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Platform } from "react-native";
import DeviceInfo from "react-native-device-info";
import { InAppBrowser } from "react-native-inappbrowser-reborn";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";

import {
  TurnkeyError,
  TurnkeyErrorCodes,
  TurnkeyNetworkError,
  type Session,
  type TDeleteSubOrganizationResponse,
  type TStampLoginResponse,
  type ProxyTGetWalletKitConfigResponse,
  type v1SignRawPayloadResult,
  type v1User,
  type v1PrivateKey,
  type BaseAuthResult,
  AuthAction,
  type PasskeyAuthResult,
  type WalletAuthResult,
  v1BootProof,
  TGetSendTransactionStatusResponse,
  OAuthProviders,
} from "@turnkey/sdk-types";

import {
  type TurnkeyCallbacks,
  type TurnkeyProviderConfig,
  AuthMethod,
  AuthState,
  ClientState,
} from "../types/base";

import type {
  HandleAppleOauthParams,
  HandleDiscordOauthParams,
  HandleFacebookOauthParams,
  HandleGoogleOauthParams,
  HandleXOauthParams,
  RefreshUserParams,
  RefreshWalletsParams,
  ExportWalletParams,
  ExportPrivateKeyParams,
  ExportWalletAccountParams,
  ImportWalletParams,
  ImportPrivateKeyParams,
} from "../types/method-types";
import { ClientContext } from "./Types";
import { decryptExportBundle, generateP256KeyPair } from "@turnkey/crypto";
import {
  encryptWalletToBundle,
  encryptPrivateKeyToBundle,
} from "@turnkey/crypto";

/**
 * @inline
 */
interface TurnkeyProviderProps {
  children: ReactNode;
  config: TurnkeyProviderConfig;
  callbacks?: TurnkeyCallbacks | undefined;
}

/**
 * Provides Turnkey client authentication, session management, wallet operations, and user profile management
 * for the React Native Wallet Kit SDK. This context provider encapsulates all core authentication flows (Passkey, OTP, OAuth),
 * session lifecycle (creation, expiration, refresh), wallet import/export, and user profile updates (email, phone, name).
 *
 * The provider automatically initializes the Turnkey client, fetches configuration (including proxy auth config if needed),
 * and synchronizes session and authentication state. It exposes a comprehensive set of methods for authentication flows,
 * wallet management, and user profile operations, as well as UI handlers for modal-driven flows.
 *
 * Features:
 * - Passkey, OTP (Email/SMS), and OAuth (Google, Apple, Facebook, Discord, X) authentication and sign-up flows.
 * - React Native-specific OAuth: opens an in-app browser (Custom Tabs/Safari View Controller) and deep-links back via the configured app scheme.
 * - Session management: creation, expiration scheduling, refresh, and clearing.
 * - Wallet management: fetch, import, export, account management.
 * - User profile management: email, phone, name, OAuth provider, and passkey linking/removal.
 * - Error handling and callback integration for custom error and event responses.
 *
 * Usage:
 * Wrap your application with `TurnkeyProvider` to enable authentication and wallet features via context.
 *
 * @param config - The Turnkey provider configuration object.
 * @param children - React children to be rendered within the provider.
 * @param callbacks - Optional callbacks for error handling and session events.
 *
 * @returns A React context provider exposing authentication, wallet, and user management methods and state.
 */
export const TurnkeyProvider: React.FC<TurnkeyProviderProps> = ({
  config,
  children,
  callbacks,
}) => {
  const [client, setClient] = useState<TurnkeyClient | undefined>(undefined);
  const [session, setSession] = useState<Session | undefined>(undefined);
  const [masterConfig, setMasterConfig] = useState<
    TurnkeyProviderConfig | undefined
  >(undefined);
  const [wallets, setWallets] = useState<Wallet[]>([]);
  // we use this custom hook to only update the state if the value is different
  // this is so the WalletConnect listener effect only re-runs when it needs to
  const [walletProviders, setWalletProviders] = useWalletProviderState();
  const [user, setUser] = useState<v1User | undefined>(undefined);
  const [clientState, setClientState] = useState<ClientState>();
  const [authState, setAuthState] = useState<AuthState>(
    AuthState.Unauthenticated,
  );

  const expiryTimeoutsRef = useRef<TimerMap>({});
  const proxyAuthConfigRef = useRef<ProxyTGetWalletKitConfigResponse | null>(
    null,
  );
  // Stores the developer's custom MFA handler set via setMfaHandler.
  // When unset, the default httpClient MFA behavior is used (no onMfaRequired callback).
  const mfaHandlerRef = useRef<
    ((context: MfaContext) => Promise<void>) | undefined
  >(undefined);

  const [allSessions, setAllSessions] = useState<
    Record<string, Session> | undefined
  >(undefined);

  // if there is no authProxyConfigId or if autoFetchWalletKitConfig is specifically
  // set to false, we don't need to fetch the config
  const shouldFetchWalletKitConfig =
    config.authProxyConfigId != null &&
    config.authProxyConfigId !== "" &&
    config.autoFetchWalletKitConfig !== false;

  const buildConfig = (
    proxyAuthConfig?: ProxyTGetWalletKitConfigResponse | undefined,
  ) => {
    // Juggle the local overrides with the values set in the dashboard (proxyAuthConfig).
    // Normalize potentially empty string values coming from the app-level config
    const sanitizedAuthProxyUrl =
      config.authProxyUrl && config.authProxyUrl.trim()
        ? config.authProxyUrl
        : undefined;
    // The auth proxy omits `enabledProviders` from its JSON response when the list is
    // empty (e.g. only a custom OIDC provider is used), so treat a missing list as empty.
    const enabledProviders = proxyAuthConfig
      ? (proxyAuthConfig.enabledProviders ?? [])
      : undefined;

    // Resolve OTP enablement
    const emailOtpEnabled =
      config.auth?.otp?.email ?? enabledProviders?.includes("email") ?? false;
    const smsOtpEnabled =
      config.auth?.otp?.sms ?? enabledProviders?.includes("sms") ?? false;

    // Resolve shared redirect; do NOT attach scheme here. We'll attach in handler on demand.
    const appScheme = config.auth?.oauth?.appScheme ?? undefined;
    const redirectUrl =
      config.auth?.oauth?.redirectUri ??
      proxyAuthConfig?.oauthRedirectUrl ??
      TURNKEY_OAUTH_REDIRECT_URL;

    // Warn if they are trying to set auth proxy only settings directly
    if (proxyAuthConfig) {
      if (config.auth?.sessionExpirationSeconds) {
        console.warn(
          "Turnkey SDK warning. You have set sessionExpirationSeconds directly in the TurnkeyProvider. This setting will be ignored because you are using an auth proxy. Please configure session expiration in the Turnkey dashboard.",
        );
      }
      if (
        config.auth?.otp?.alphanumeric !== undefined &&
        shouldFetchWalletKitConfig
      ) {
        console.warn(
          "Turnkey SDK warning. You have set otpAlphanumeric directly in the TurnkeyProvider. This setting will be ignored because you are using an auth proxy. Please configure OTP settings in the Turnkey dashboard.",
        );
      }
      if (config.auth?.otp?.length && shouldFetchWalletKitConfig) {
        console.warn(
          "Turnkey SDK warning. You have set otpLength directly in the TurnkeyProvider. This setting will be ignored because you are using an auth proxy. Please configure OTP settings in the Turnkey dashboard.",
        );
      }
    }

    // These are settings that can only be set via the auth proxy config
    const authProxyPrioSettings = {
      sessionExpirationSeconds:
        proxyAuthConfig?.sessionExpirationSeconds ??
        config.auth?.sessionExpirationSeconds,
      otp: {
        alphanumeric:
          proxyAuthConfig?.otpAlphanumeric ??
          config.auth?.otp?.alphanumeric ??
          true,
        length: proxyAuthConfig?.otpLength ?? config.auth?.otp?.length ?? "6",
      },
    };

    const scopePasskeyToUser = config.auth?.scopePasskeyToUser ?? true;

    return {
      ...config,
      scopePasskeyToUser,
      // Ensure empty strings are not forwarded as URLs
      authProxyUrl: sanitizedAuthProxyUrl,

      // Overrides:
      auth: {
        ...config.auth,
        // Proxy-controlled settings
        sessionExpirationSeconds:
          authProxyPrioSettings.sessionExpirationSeconds,
        otp: {
          ...config.auth?.otp,
          // Enablement flags
          email: emailOtpEnabled,
          sms: smsOtpEnabled,
          // Proxy-only settings
          alphanumeric: authProxyPrioSettings.otp.alphanumeric,
          length: authProxyPrioSettings.otp.length,
        },
        // OAuth shared settings
        oauth: {
          ...config.auth?.oauth,
          ...(appScheme && { appScheme }),
          redirectUri: redirectUrl,
        },
        autoRefreshSession: config.auth?.autoRefreshSession ?? true,
        scopePasskeyToUser,
      },
      autoRefreshManagedState: config.autoRefreshManagedState ?? true,
    } as TurnkeyProviderConfig;
  };

  const oauthSettings = useMemo(() => {
    const oauth = masterConfig?.auth?.oauth;
    const proxyClientIds = proxyAuthConfigRef.current?.oauthClientIds as
      | Record<string, string | undefined>
      | undefined;
    const appScheme = oauth?.appScheme;
    const defaultRedirectUri =
      oauth?.redirectUri ??
      proxyAuthConfigRef.current?.oauthRedirectUrl ??
      TURNKEY_OAUTH_REDIRECT_URL;
    // For Discord and X, default to scheme-based deep link if no explicit redirect.
    const schemeRedirectUri = appScheme
      ? `${appScheme}://`
      : defaultRedirectUri;

    return {
      google: {
        // TODO: We left an opening for Google to have separate clientIDs for web and iOS/Android if needed. In this helper, we just return the clientID as primaryClientId?.webClientId since it's the only one right now
        clientId:
          oauth?.google?.primaryClientId?.webClientId ?? proxyClientIds?.google,
        secondaryClientIds: oauth?.google?.secondaryClientIds ?? [],
        redirectUri: oauth?.google?.redirectUri ?? defaultRedirectUri,
        appScheme,
      },
      apple: {
        serviceId:
          oauth?.apple?.primaryClientId?.serviceId ?? proxyClientIds?.apple,
        iosBundleId: oauth?.apple?.primaryClientId?.iosBundleId,
        secondaryClientIds: oauth?.apple?.secondaryClientIds ?? [],
        redirectUri: oauth?.apple?.redirectUri ?? defaultRedirectUri,
        appScheme,
      },
      facebook: {
        clientId: oauth?.facebook?.primaryClientId ?? proxyClientIds?.facebook,
        secondaryClientIds: oauth?.facebook?.secondaryClientIds ?? [],
        redirectUri: oauth?.facebook?.redirectUri ?? defaultRedirectUri,
        appScheme,
      },
      x: {
        clientId: oauth?.x?.primaryClientId ?? proxyClientIds?.x,
        secondaryClientIds: oauth?.x?.secondaryClientIds ?? [],
        redirectUri: oauth?.x?.redirectUri ?? schemeRedirectUri,
        appScheme,
      },
      discord: {
        clientId: oauth?.discord?.primaryClientId ?? proxyClientIds?.discord,
        secondaryClientIds: oauth?.discord?.secondaryClientIds ?? [],
        redirectUri: oauth?.discord?.redirectUri ?? schemeRedirectUri,
        appScheme,
      },
    } as const;
  }, [masterConfig]);

  /**
   * Initializes the Turnkey client with the provided configuration.
   * This function sets up the client, fetches the proxy auth config if needed,
   * and prepares the client for use in authentication and wallet operations.
   *
   * @internal
   */
  const initializeClient = async () => {
    if (!masterConfig || client || clientState == ClientState.Loading) return;

    try {
      setClientState(ClientState.Loading);
      const turnkeyClient = new TurnkeyClient({
        apiBaseUrl: masterConfig.apiBaseUrl,
        authProxyUrl: masterConfig.authProxyUrl,
        authProxyConfigId: masterConfig.authProxyConfigId,
        organizationId: masterConfig.organizationId,
        defaultStamperType: masterConfig.defaultStamperType,
        scopePasskeyToUser: masterConfig.scopePasskeyToUser ?? true,

        ...(masterConfig.passkeyConfig
          ? {
              passkeyConfig: {
                rpId: masterConfig.passkeyConfig.rpId,
                timeout: masterConfig.passkeyConfig.timeout ?? 60000,
                userVerification:
                  masterConfig.passkeyConfig.userVerification ?? "preferred",
                allowCredentials:
                  masterConfig.passkeyConfig.allowCredentials ?? [],
              },
            }
          : {}),

        ...(masterConfig.walletConfig
          ? { walletConfig: masterConfig.walletConfig }
          : {}),
      });

      await turnkeyClient.init();
      setClient(turnkeyClient);

      // Don't set clientState to ready until we fetch the proxy auth config (See other fetchProxyAuthConfig useEffect)
    } catch (error) {
      setClientState(ClientState.Error);
      if (
        error instanceof TurnkeyError ||
        error instanceof TurnkeyNetworkError
      ) {
        callbacks?.onError?.(error);
      } else {
        callbacks?.onError?.(
          new TurnkeyError(
            `Failed to initialize Turnkey client`,
            TurnkeyErrorCodes.INITIALIZE_CLIENT_ERROR,
            error,
          ),
        );
      }
    }
  };

  /**
   * @internal
   * Schedules a session expiration and warning timer for the given session key.
   *
   * - Sets up two timers: one for warning before expiry and one for actual expiry.
   * - Uses capped timeouts under the hood so delays > 24.8 days are safe (see utils/timers.ts).
   *
   * @param params.sessionKey - The key of the session to schedule expiration for.
   * @param params.expiry - The expiration time in seconds since epoch.
   * @throws {TurnkeyError} If an error occurs while scheduling the session expiration.
   */
  async function scheduleSessionExpiration(params: {
    sessionKey: string;
    expiry: number; // seconds since epoch
  }) {
    const { sessionKey, expiry } = params;

    try {
      const warnKey = `${sessionKey}-warning`;

      // Replace any prior timers for this session
      clearKey(expiryTimeoutsRef.current, sessionKey);
      clearKey(expiryTimeoutsRef.current, warnKey);

      const now = Date.now();
      const expiryMs = expiry * 1000;
      const timeUntilExpiry = expiryMs - now;

      const beforeExpiry = async () => {
        const activeSession = await getSession();

        if (!activeSession && expiryTimeoutsRef.current[warnKey]) {
          // Keep nudging until session materializes (short 10s timer is fine)
          setTimeoutInMap(
            expiryTimeoutsRef.current,
            warnKey,
            beforeExpiry,
            10_000,
          );
          return;
        }

        const session = await getSession({ sessionKey });
        if (!session) return;

        callbacks?.beforeSessionExpiry?.({ sessionKey });

        if (masterConfig?.auth?.autoRefreshSession) {
          await refreshSession({
            expirationSeconds: session.expirationSeconds!,
            sessionKey,
          });
        }
      };

      const expireSession = async () => {
        const expiredSession = await getSession({ sessionKey });
        if (!expiredSession) return;

        callbacks?.onSessionExpired?.({ sessionKey });

        if ((await getActiveSessionKey()) === sessionKey) {
          setSession(undefined);
        }

        setAllSessions((prev) => {
          if (!prev) return prev;
          const next = { ...prev };
          delete next[sessionKey];
          return next;
        });

        await clearSession({ sessionKey });

        // Remove timers for this session
        clearKey(expiryTimeoutsRef.current, sessionKey);
        clearKey(expiryTimeoutsRef.current, warnKey);

        await logout();
      };

      // Already expired → expire immediately
      if (timeUntilExpiry <= 0) {
        await expireSession();
        return;
      }

      // Warning timer (if threshold is in the future)
      const warnAt = expiryMs - SESSION_WARNING_THRESHOLD_MS;
      if (warnAt <= now) {
        void beforeExpiry(); // fire-and-forget is fine
      } else {
        setCappedTimeoutInMap(
          expiryTimeoutsRef.current,
          warnKey,
          beforeExpiry,
          warnAt - now,
        );
      }

      // Actual expiry timer (safe for long delays)
      setCappedTimeoutInMap(
        expiryTimeoutsRef.current,
        sessionKey,
        expireSession,
        timeUntilExpiry,
      );
    } catch (error) {
      if (
        error instanceof TurnkeyError ||
        error instanceof TurnkeyNetworkError
      ) {
        callbacks?.onError?.(error);
      } else {
        callbacks?.onError?.(
          new TurnkeyError(
            `Failed to schedule session expiration for ${sessionKey}`,
            TurnkeyErrorCodes.SCHEDULE_SESSION_EXPIRY_ERROR,
            error,
          ),
        );
      }
    }
  }

  /**
   * Clears all scheduled session timers (warning + expiry).
   *
   * - Removes all active timers managed by this client.
   * - Useful on re-init or logout to avoid stale timers.
   *
   * @throws {TurnkeyError} If an error occurs while clearing the timers.
   */
  function clearSessionTimeouts(sessionKeys?: string[]) {
    try {
      if (sessionKeys) {
        clearKeys(expiryTimeoutsRef.current, sessionKeys);
      } else {
        clearAll(expiryTimeoutsRef.current); // clears & deletes everything
      }
    } catch (error) {
      if (
        error instanceof TurnkeyError ||
        error instanceof TurnkeyNetworkError
      ) {
        callbacks?.onError?.(error);
      } else {
        callbacks?.onError?.(
          new TurnkeyError(
            "Failed to clear session timeouts",
            TurnkeyErrorCodes.CLEAR_SESSION_TIMEOUTS_ERROR,
            error,
          ),
        );
      }
    }
  }

  /**
   * Initializes the user sessions by fetching all active sessions and setting up their state.
   * @internal
   */
  const initializeSessions = async () => {
    setSession(undefined);
    setAllSessions(undefined);
    try {
      const allLocalStorageSessions = await getAllSessions();
      if (!allLocalStorageSessions) return;

      await Promise.all(
        Object.keys(allLocalStorageSessions).map(async (sessionKey) => {
          const s = allLocalStorageSessions?.[sessionKey];
          if (!isValidSession(s)) {
            await clearSession({ sessionKey });
            if (sessionKey === (await getActiveSessionKey())) {
              setSession(undefined);
            }
            delete allLocalStorageSessions[sessionKey];
            return;
          }

          await scheduleSessionExpiration({
            sessionKey,
            expiry: s!.expiry,
          });
        }),
      );

      setAllSessions(allLocalStorageSessions || undefined);
      const activeSessionKey = await client?.getActiveSessionKey();
      if (activeSessionKey) {
        if (!allLocalStorageSessions[activeSessionKey]) {
          return;
        }
        setSession(allLocalStorageSessions[activeSessionKey]);
        const user = await maybeRefreshUser();
        await maybeRefreshWallets();

        if (client)
          await applyPasskeyScope(
            client,
            client.config.passkeyConfig,
            user,
            masterConfig?.auth?.scopePasskeyToUser,
          );

        return;
      }
    } catch (error) {
      if (
        error instanceof TurnkeyError ||
        error instanceof TurnkeyNetworkError
      ) {
        callbacks?.onError?.(error);
      } else {
        callbacks?.onError?.(
          new TurnkeyError(
            `Failed to initialize sessions`,
            TurnkeyErrorCodes.INITIALIZE_SESSION_ERROR,
            error,
          ),
        );
      }
    }
  };

  /**
   * @internal
   * Handles the post-authentication flow.
   *
   * - This function is called after a successful authentication (login or sign-up) via any supported method (Passkey, Wallet, OTP, OAuth).
   * - It fetches the active session and all sessions, updates the session state, and schedules session expiration and warning timeouts.
   * - It also refreshes the user's wallets and profile information to ensure the provider state is up to date.
   * - This function is used internally after all authentication flows to synchronize state and trigger any necessary callbacks.
   *
   * @returns A void promise.
   * @throws {TurnkeyError} If the client is not initialized or if there is an error during the process.
   */
  const handlePostAuth = async (params: {
    method: AuthMethod;
    action: AuthAction;
    identifier: string;
  }) => {
    const { method, action, identifier } = params;
    try {
      const sessionKey = await getActiveSessionKey();
      const session = await getSession({
        ...(sessionKey && { sessionKey }),
      });

      if (session && sessionKey)
        await scheduleSessionExpiration({
          sessionKey,
          expiry: session.expiry,
        });

      const allSessions = await client!.getAllSessions();

      setSession(session);
      setAllSessions(allSessions);

      await maybeRefreshWallets();
      const user = await maybeRefreshUser();

      if (client)
        await applyPasskeyScope(
          client,
          client.config.passkeyConfig,
          user,
          masterConfig?.auth?.scopePasskeyToUser,
        );

      callbacks?.onAuthenticationSuccess?.({
        session,
        method,
        action,
        identifier,
      });
    } catch (error) {
      if (
        error instanceof TurnkeyError ||
        error instanceof TurnkeyNetworkError
      ) {
        callbacks?.onError?.(error);
      } else {
        callbacks?.onError?.(
          new TurnkeyError(
            `Failed to handle post-authentication`,
            TurnkeyErrorCodes.HANDLE_POST_AUTH_ERROR,
            error,
          ),
        );
      }
    }
  };

  /**
   * @internal
   * Handles the post-logout flow.
   *
   * - This function is called after a successful logout or session clear.
   * - It clears all scheduled session expiration and warning timeouts associated to the session key to prevent memory leaks.
   * - It resets the session state, removes user data from memory, the logged out session from all sessions state, and clears the wallets list.
   * - This ensures that all sensitive information is removed from the provider state after logout.
   * - Called internally after logout or when all sessions are cleared.
   *
   * @returns void
   * @throws {TurnkeyError} If there is an error during the post-logout process.
   */
  const handlePostLogout = useCallback(
    async (sessionKey?: string) => {
      try {
        const timeoutKeys = sessionKey
          ? [sessionKey, `${sessionKey}-warning`]
          : undefined;
        clearSessionTimeouts(timeoutKeys);
        setAllSessions((prev) => {
          if (!prev) return prev;
          if (sessionKey) {
            const next = { ...prev };
            delete next[sessionKey];
            return next;
          }
          return {};
        });
        setSession(undefined);
        setUser(undefined);
        setWallets([]);
        if (client)
          await resetPasskeyScope(client, client.config.passkeyConfig);
      } catch (error) {
        callbacks?.onError?.(
          new TurnkeyError(
            `Failed to handle post logout`,
            TurnkeyErrorCodes.HANDLE_POST_LOGOUT_ERROR,
            error,
          ),
        );
      }
    },
    [callbacks, clearSessionTimeouts, client, masterConfig?.passkeyConfig],
  );

  const createPasskey = useCallback(
    async (params?: CreatePasskeyParams): Promise<CreatePasskeyResult> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      return withTurnkeyErrorHandling(
        () => client.createPasskey({ ...params }),
        () => logout(),
        callbacks,
        "Failed to create passkey",
      );
    },
    [client, callbacks],
  );

  const createHttpClient = useCallback(
    (params?: CreateHttpClientParams): TurnkeySDKClientBase => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      return client.createHttpClient(params);
    },
    [client],
  );

  const overrideApiKeyStamper = useCallback(
    (params: OverrideApiKeyStamperParams): Promise<void> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      return client.overrideApiKeyStamper(params);
    },
    [client],
  );

  const overridePasskeyStamper = useCallback(
    (params: OverridePasskeyStamperParams): Promise<void> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      return client.overridePasskeyStamper(params);
    },
    [client],
  );

  const overrideAttestedStamper = useCallback(
    (params: OverrideAttestedStamperParams): Promise<void> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      return client.overrideAttestedStamper(params);
    },
    [client],
  );

  const logout: (params?: LogoutParams) => Promise<void> = useCallback(
    async (params?: { sessionKey?: string }): Promise<void> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      await withTurnkeyErrorHandling(
        async () => {
          // If no sessionKey is provided, we try to get the active one.
          let sessionKey = params?.sessionKey;
          if (!sessionKey) sessionKey = await getActiveSessionKey();
          await client.logout(params);
          // We only handle post logout if the sessionKey is defined since that means we actually logged out of a session.
          if (sessionKey) await handlePostLogout(sessionKey);
        },
        () => logout(),
        callbacks,
        "Failed to logout",
      );

      return;
    },
    [client, callbacks, handlePostLogout],
  );

  const loginWithPasskey = useCallback(
    async (params?: LoginWithPasskeyParams): Promise<PasskeyAuthResult> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }

      const expirationSeconds =
        params?.expirationSeconds ??
        masterConfig?.auth?.sessionExpirationSeconds ??
        DEFAULT_SESSION_EXPIRATION_IN_SECONDS;
      const res = await withTurnkeyErrorHandling(
        () => client.loginWithPasskey({ ...params, expirationSeconds }),
        () => logout(),
        callbacks,
        "Failed to login with passkey",
      );
      if (res) {
        await handlePostAuth({
          method: AuthMethod.Passkey,
          action: AuthAction.LOGIN,
          identifier: res.credentialId,
        });
      }
      return res;
    },
    [client, callbacks],
  );

  const signUpWithPasskey = useCallback(
    async (params?: SignUpWithPasskeyParams): Promise<PasskeyAuthResult> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      if (!masterConfig) {
        throw new TurnkeyError(
          "Config is not ready yet!",
          TurnkeyErrorCodes.INVALID_CONFIGURATION,
        );
      }
      // If createSubOrgParams is not provided, use the default from masterConfig
      let createSubOrgParams =
        params?.createSubOrgParams ??
        masterConfig.auth?.createSuborgParams?.passkeyAuth;
      params =
        createSubOrgParams !== undefined
          ? { ...params, createSubOrgParams }
          : { ...params };

      const expirationSeconds =
        params.expirationSeconds ??
        masterConfig?.auth?.sessionExpirationSeconds ??
        DEFAULT_SESSION_EXPIRATION_IN_SECONDS;

      const websiteName =
        Platform.OS === "web" && typeof window !== "undefined"
          ? window.location.hostname
          : DeviceInfo.getApplicationName() ||
            DeviceInfo.getBundleId() ||
            "mobile-app";
      const timestamp =
        new Date().toLocaleDateString() +
        "-" +
        new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        });

      // We allow passkeyName to be passed in thru the provider or thru the params of this function directly.
      // This is because signUpWithPasskey will create a new passkey using that name.
      // Any extra authenticators will be created after the first one. (see core implementation)
      const passkeyName =
        params?.passkeyDisplayName ??
        masterConfig.auth?.createSuborgParams?.passkeyAuth?.passkeyName ??
        `${websiteName}-${timestamp}`;

      const res = await withTurnkeyErrorHandling(
        () =>
          client.signUpWithPasskey({
            ...params,
            passkeyDisplayName: passkeyName,
            expirationSeconds,
          }),
        () => logout(),
        callbacks,
        "Failed to sign up with passkey",
      );
      if (res) {
        await handlePostAuth({
          method: AuthMethod.Passkey,
          action: AuthAction.SIGNUP,
          identifier: res.credentialId,
        });
      }
      return res;
    },
    [client, callbacks],
  );

  const initOtp = useCallback(
    async (params: InitOtpParams): Promise<InitOtpResult> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      return withTurnkeyErrorHandling(
        () => client.initOtp(params),
        () => logout(),
        callbacks,
        "Failed to initialize OTP",
      );
    },
    [client, callbacks],
  );

  const verifyOtp = useCallback(
    async (params: VerifyOtpParams): Promise<VerifyOtpResult> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      const res = await withTurnkeyErrorHandling(
        () => client.verifyOtp(params),
        () => logout(),
        callbacks,
        "Failed to verify OTP",
      );
      // Automatically override the attested stamper with the verification token
      await client.overrideAttestedStamper({
        verificationToken: res.verificationToken,
        publicKey: res.publicKey,
      });
      return res;
    },
    [client, callbacks],
  );

  const exchangeOauth2Code = useCallback(
    async (params: ExchangeOauth2CodeParams): Promise<string> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      return withTurnkeyErrorHandling(
        () => client.exchangeOauth2Code(params),
        () => logout(),
        callbacks,
        "Failed to exchange OAuth 2.0 authorization code",
      );
    },
    [client, callbacks],
  );

  const loginWithOtp = useCallback(
    async (params: LoginWithOtpParams): Promise<BaseAuthResult> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }

      const expirationSeconds =
        params?.expirationSeconds ??
        masterConfig?.auth?.sessionExpirationSeconds ??
        DEFAULT_SESSION_EXPIRATION_IN_SECONDS;
      const res = await withTurnkeyErrorHandling(
        () => client.loginWithOtp({ ...params, expirationSeconds }),
        () => logout(),
        callbacks,
        "Failed to login with OTP",
      );
      if (res) {
        await handlePostAuth({
          method: AuthMethod.Otp,
          action: AuthAction.LOGIN,
          identifier: params.verificationToken,
        });
      }
      return res;
    },
    [client, callbacks, masterConfig],
  );

  const signUpWithOtp = useCallback(
    async (params: SignUpWithOtpParams): Promise<BaseAuthResult> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      if (!masterConfig) {
        throw new TurnkeyError(
          "Config is not ready yet!",
          TurnkeyErrorCodes.INVALID_CONFIGURATION,
        );
      }
      // If createSubOrgParams is not provided, use the default from masterConfig
      let createSubOrgParams = params.createSubOrgParams;
      if (!createSubOrgParams && masterConfig?.auth?.createSuborgParams) {
        if (params.otpType === OtpType.Email) {
          createSubOrgParams =
            masterConfig.auth.createSuborgParams.emailOtpAuth;
        } else if (params.otpType === OtpType.Sms) {
          createSubOrgParams = masterConfig.auth.createSuborgParams.smsOtpAuth;
        }
      }
      params =
        createSubOrgParams !== undefined
          ? { ...params, createSubOrgParams }
          : { ...params };

      const expirationSeconds =
        params?.expirationSeconds ??
        masterConfig?.auth?.sessionExpirationSeconds ??
        DEFAULT_SESSION_EXPIRATION_IN_SECONDS;

      const res = await withTurnkeyErrorHandling(
        () => client.signUpWithOtp({ ...params, expirationSeconds }),
        () => logout(),
        callbacks,
        "Failed to sign up with OTP",
      );
      if (res) {
        await handlePostAuth({
          method: AuthMethod.Otp,
          action: AuthAction.SIGNUP,
          identifier: params.verificationToken,
        });
      }
      return res;
    },
    [client, callbacks, masterConfig],
  );

  const completeOtp = useCallback(
    async (
      params: CompleteOtpParams,
    ): Promise<
      BaseAuthResult & { verificationToken: string; action: AuthAction }
    > => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      if (!masterConfig) {
        throw new TurnkeyError(
          "Config is not ready yet!",
          TurnkeyErrorCodes.INVALID_CONFIGURATION,
        );
      }

      // If createSubOrgParams is not provided, use the default from masterConfig
      let createSubOrgParams = params.createSubOrgParams;
      if (!createSubOrgParams && masterConfig?.auth?.createSuborgParams) {
        if (params.otpType === OtpType.Email) {
          createSubOrgParams =
            masterConfig.auth.createSuborgParams.emailOtpAuth;
        } else if (params.otpType === OtpType.Sms) {
          createSubOrgParams = masterConfig.auth.createSuborgParams.smsOtpAuth;
        }
      }
      params =
        createSubOrgParams !== undefined
          ? { ...params, createSubOrgParams }
          : { ...params };

      const expirationSeconds =
        params?.expirationSeconds ??
        masterConfig?.auth?.sessionExpirationSeconds ??
        DEFAULT_SESSION_EXPIRATION_IN_SECONDS;

      const res = await withTurnkeyErrorHandling(
        () => client.completeOtp({ ...params, expirationSeconds }),
        () => logout(),
        callbacks,
        "Failed to complete OTP",
      );
      if (res) {
        await handlePostAuth({
          method: AuthMethod.Otp,
          action: res.action,
          identifier: res.verificationToken,
        });
      }
      return res;
    },
    [client, callbacks, masterConfig],
  );

  const loginWithOauth = useCallback(
    async (params: LoginWithOauthParams): Promise<BaseAuthResult> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }

      const expirationSeconds =
        params?.expirationSeconds ??
        masterConfig?.auth?.sessionExpirationSeconds ??
        DEFAULT_SESSION_EXPIRATION_IN_SECONDS;
      const res = await withTurnkeyErrorHandling(
        () => client.loginWithOauth({ ...params, expirationSeconds }),
        () => logout(),
        callbacks,
        "Failed to login with OAuth",
      );
      if (res) {
        await handlePostAuth({
          method: AuthMethod.Oauth,
          action: AuthAction.LOGIN,
          identifier: params.oidcToken,
        });
      }
      return res;
    },
    [client, callbacks, masterConfig],
  );

  const signUpWithOauth = useCallback(
    async (params: SignUpWithOauthParams): Promise<BaseAuthResult> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      if (!masterConfig) {
        throw new TurnkeyError(
          "Config is not ready yet!",
          TurnkeyErrorCodes.INVALID_CONFIGURATION,
        );
      }
      // If createSubOrgParams is not provided, use the default from masterConfig
      let createSubOrgParams =
        params.createSubOrgParams ??
        masterConfig.auth?.createSuborgParams?.oauth;
      params =
        createSubOrgParams !== undefined
          ? { ...params, createSubOrgParams }
          : { ...params };

      const expirationSeconds =
        params?.expirationSeconds ??
        masterConfig?.auth?.sessionExpirationSeconds ??
        DEFAULT_SESSION_EXPIRATION_IN_SECONDS;

      const res = await withTurnkeyErrorHandling(
        () => client.signUpWithOauth({ ...params, expirationSeconds }),
        () => logout(),
        callbacks,
        "Failed to sign up with OAuth",
      );
      if (res) {
        await handlePostAuth({
          method: AuthMethod.Oauth,
          action: AuthAction.SIGNUP,
          identifier: params.oidcToken,
        });
      }
      return res;
    },
    [client, callbacks, masterConfig],
  );

  const completeOauth = useCallback(
    async (
      params: CompleteOauthParams,
    ): Promise<BaseAuthResult & { action: AuthAction }> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      if (!masterConfig) {
        throw new TurnkeyError(
          "Config is not ready yet!",
          TurnkeyErrorCodes.INVALID_CONFIGURATION,
        );
      }

      // If createSubOrgParams is not provided, use the default from masterConfig
      const createSubOrgParams =
        params.createSubOrgParams ??
        masterConfig.auth?.createSuborgParams?.oauth;

      params =
        createSubOrgParams !== undefined
          ? { ...params, createSubOrgParams }
          : { ...params };

      const expirationSeconds =
        params?.expirationSeconds ??
        masterConfig?.auth?.sessionExpirationSeconds ??
        DEFAULT_SESSION_EXPIRATION_IN_SECONDS;

      const res = await withTurnkeyErrorHandling(
        () => client.completeOauth({ ...params, expirationSeconds }),
        () => logout(),
        callbacks,
        "Failed to complete OAuth",
      );
      if (res) {
        await handlePostAuth({
          method: AuthMethod.Oauth,
          action: res.action,
          identifier: params.oidcToken,
        });
      }
      return res;
    },
    [client, callbacks, masterConfig],
  );

  const fetchWallets = useCallback(
    async (params?: FetchWalletsParams): Promise<Wallet[]> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      return withTurnkeyErrorHandling(
        () => client.fetchWallets(params),
        () => logout(),
        callbacks,
        "Failed to fetch wallets",
      );
    },
    [client, callbacks],
  );

  const fetchWalletProviders = useCallback(
    async (chain?: Chain): Promise<WalletProvider[]> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      return withTurnkeyErrorHandling(
        async () => {
          const newProviders = await client.fetchWalletProviders(chain);
          setWalletProviders(newProviders);
          return newProviders;
        },
        undefined,
        callbacks,
        "Failed to fetch wallet providers",
      );
    },
    [client, callbacks],
  );

  const disconnectWalletAccount = useCallback(
    async (walletProvider: WalletProvider): Promise<void> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }

      await withTurnkeyErrorHandling(
        async () => {
          await client.disconnectWalletAccount(walletProvider);
        },
        undefined,
        callbacks,
        "Failed to disconnect wallet account",
      );
    },
    [client, callbacks],
  );

  const switchWalletAccountChain = useCallback(
    async (params: SwitchWalletAccountChainParams): Promise<void> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }

      await withTurnkeyErrorHandling(
        async () => {
          await client.switchWalletAccountChain({
            ...params,
            walletProviders,
          });
        },
        undefined,
        callbacks,
        "Failed to switch wallet account chain",
      );
    },
    [client, walletProviders, callbacks],
  );

  const buildWalletLoginRequest = useCallback(
    async (
      params: BuildWalletLoginRequestParams,
    ): Promise<BuildWalletLoginRequestResult> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }

      const expirationSeconds =
        params?.expirationSeconds ??
        masterConfig?.auth?.sessionExpirationSeconds ??
        DEFAULT_SESSION_EXPIRATION_IN_SECONDS;
      return await withTurnkeyErrorHandling(
        () => client.buildWalletLoginRequest({ ...params, expirationSeconds }),
        undefined,
        callbacks,
        "Failed to build wallet login request",
      );
    },
    [client, callbacks, masterConfig],
  );

  const loginWithWallet = useCallback(
    async (params: LoginWithWalletParams): Promise<WalletAuthResult> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }

      const expirationSeconds =
        params?.expirationSeconds ??
        masterConfig?.auth?.sessionExpirationSeconds ??
        DEFAULT_SESSION_EXPIRATION_IN_SECONDS;
      const res = await withTurnkeyErrorHandling(
        () => client.loginWithWallet({ ...params, expirationSeconds }),
        undefined,
        callbacks,
        "Failed to login with wallet",
      );
      if (res) {
        await handlePostAuth({
          method: AuthMethod.Wallet,
          action: AuthAction.LOGIN,
          identifier: res.address,
        });
      }
      return res;
    },
    [client, callbacks, handlePostAuth, masterConfig],
  );

  const signUpWithWallet = useCallback(
    async (params: SignUpWithWalletParams): Promise<WalletAuthResult> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      if (!masterConfig) {
        throw new TurnkeyError(
          "Config is not ready yet!",
          TurnkeyErrorCodes.INVALID_CONFIGURATION,
        );
      }

      let createSubOrgParams =
        params.createSubOrgParams ??
        masterConfig.auth?.createSuborgParams?.walletAuth;
      params =
        createSubOrgParams !== undefined
          ? { ...params, createSubOrgParams }
          : { ...params };

      const expirationSeconds =
        params?.expirationSeconds ??
        masterConfig?.auth?.sessionExpirationSeconds ??
        DEFAULT_SESSION_EXPIRATION_IN_SECONDS;
      const res = await withTurnkeyErrorHandling(
        () => client.signUpWithWallet({ ...params, expirationSeconds }),
        undefined,
        callbacks,
        "Failed to sign up with wallet",
      );
      if (res) {
        await handlePostAuth({
          method: AuthMethod.Wallet,
          action: AuthAction.SIGNUP,
          identifier: res.address,
        });
      }
      return res;
    },
    [client, callbacks, handlePostAuth, masterConfig],
  );

  const loginOrSignupWithWallet = useCallback(
    async (
      params: LoginOrSignupWithWalletParams,
    ): Promise<WalletAuthResult & { action: AuthAction }> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      if (!masterConfig) {
        throw new TurnkeyError(
          "Config is not ready yet!",
          TurnkeyErrorCodes.INVALID_CONFIGURATION,
        );
      }

      let createSubOrgParams =
        params.createSubOrgParams ??
        masterConfig.auth?.createSuborgParams?.walletAuth;
      params =
        createSubOrgParams !== undefined
          ? { ...params, createSubOrgParams }
          : { ...params };

      const expirationSeconds =
        params?.expirationSeconds ??
        masterConfig?.auth?.sessionExpirationSeconds ??
        DEFAULT_SESSION_EXPIRATION_IN_SECONDS;
      const res = await withTurnkeyErrorHandling(
        () => client.loginOrSignupWithWallet({ ...params, expirationSeconds }),
        undefined,
        callbacks,
        "Failed to login or sign up with wallet",
      );
      if (res) {
        await handlePostAuth({
          method: AuthMethod.Wallet,
          action: res.action,
          identifier: res.address,
        });
      }
      return res;
    },
    [client, callbacks, handlePostAuth, masterConfig],
  );

  const fetchWalletAccounts = useCallback(
    async (params: FetchWalletAccountsParams): Promise<WalletAccount[]> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      return withTurnkeyErrorHandling(
        () => client.fetchWalletAccounts(params),
        () => logout(),
        callbacks,
        "Failed to fetch wallet accounts",
      );
    },
    [client, callbacks],
  );

  const fetchPrivateKeys = useCallback(
    async (params?: FetchPrivateKeysParams): Promise<v1PrivateKey[]> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }
      return withTurnkeyErrorHandling(
        () => client.fetchPrivateKeys(params),
        () => logout(),
        callbacks,
        "Failed to fetch private keys",
      );
    },
    [client, callbacks],
  );

  const fetchBootProofForAppProof = useCallback(
    async (params: FetchBootProofForAppProofParams): Promise<v1BootProof> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.fetchBootProofForAppProof(params),
        () => logout(),
        callbacks,
        "Failed to fetch or create delegated access user",
      );
    },
    [client, callbacks],
  );

  const signMessage = useCallback(
    async (params: SignMessageParams): Promise<v1SignRawPayloadResult> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.signMessage(params),
        () => logout(),
        callbacks,
        "Failed to sign message",
      );
    },
    [client, callbacks],
  );

  const signTransaction = useCallback(
    async (params: SignTransactionParams): Promise<string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.signTransaction(params),
        () => logout(),
        callbacks,
        "Failed to sign transaction",
      );
    },
    [client, callbacks],
  );

  const solSendTransaction = useCallback(
    async (params: SolSendTransactionParams): Promise<string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.solSendTransaction(params),
        () => logout(),
        callbacks,
        "Failed to send sol transaction",
      );
    },
    [client, callbacks],
  );

  const ethSendTransaction = useCallback(
    async (params: EthSendTransactionParams): Promise<string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.ethSendTransaction(params),
        () => logout(),
        callbacks,
        "Failed to send eth transaction",
      );
    },
    [client, callbacks],
  );

  const ethSendErc20Transfer = useCallback(
    async (params: EthSendErc20TransferParams): Promise<string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.ethSendErc20Transfer(params),
        () => logout(),
        callbacks,
        "Failed to send ERC20 transfer",
      );
    },
    [client, callbacks],
  );

  const signAndSendTransaction = useCallback(
    async (params: SignAndSendTransactionParams): Promise<string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.signAndSendTransaction(params),
        () => logout(),
        callbacks,
        "Failed to sign and send raw transaction",
      );
    },
    [client, callbacks, logout],
  );

  const pollTransactionStatus = useCallback(
    async (
      params: PollTransactionStatusParams,
    ): Promise<TGetSendTransactionStatusResponse> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.pollTransactionStatus(params),
        () => logout(),
        callbacks,
        "Failed to poll transaction status",
      );
    },
    [client, callbacks],
  );

  const fetchUser = useCallback(
    async (params?: FetchUserParams): Promise<v1User> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.fetchUser(params),
        () => logout(),
        callbacks,
        "Failed to fetch user",
      );
    },
    [client, callbacks],
  );

  const fetchOrCreateP256ApiKeyUser = useCallback(
    async (params: FetchOrCreateP256ApiKeyUserParams): Promise<v1User> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.fetchOrCreateP256ApiKeyUser(params),
        () => logout(),
        callbacks,
        "Failed to fetch or create delegated access user",
      );
    },
    [client, callbacks],
  );

  const fetchOrCreatePolicies = useCallback(
    async (
      params: FetchOrCreatePoliciesParams,
    ): Promise<FetchOrCreatePoliciesResult> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.fetchOrCreatePolicies(params),
        () => logout(),
        callbacks,
        "Failed to fetch or create delegated access user",
      );
    },
    [client, callbacks],
  );

  const updateUserEmail = useCallback(
    async (params: UpdateUserEmailParams): Promise<string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      const res = await withTurnkeyErrorHandling(
        () => client.updateUserEmail(params),
        () => logout(),
        callbacks,
        "Failed to update user email",
      );
      if (res)
        await maybeRefreshUser({
          stampWith: params?.stampWith,
          ...(params?.organizationId && {
            organizationId: params.organizationId,
          }),
          ...(params?.userId && { userId: params.userId }),
        });
      return res;
    },
    [client, callbacks],
  );

  const removeUserEmail = useCallback(
    async (params?: RemoveUserEmailParams): Promise<string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      const res = await withTurnkeyErrorHandling(
        () => client.removeUserEmail(params),
        () => logout(),
        callbacks,
        "Failed to remove user email",
      );
      if (res)
        await maybeRefreshUser({
          stampWith: params?.stampWith,
          ...(params?.organizationId && {
            organizationId: params.organizationId,
          }),
          ...(params?.userId && { userId: params.userId }),
        });
      return res;
    },
    [client, callbacks],
  );

  const updateUserPhoneNumber = useCallback(
    async (params: UpdateUserPhoneNumberParams): Promise<string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      const res = await withTurnkeyErrorHandling(
        () => client.updateUserPhoneNumber(params),
        () => logout(),
        callbacks,
        "Failed to update user phone number",
      );
      if (res)
        await maybeRefreshUser({
          stampWith: params?.stampWith,
          ...(params?.organizationId && {
            organizationId: params.organizationId,
          }),
          ...(params?.userId && { userId: params.userId }),
        });
      return res;
    },
    [client, callbacks],
  );

  const removeUserPhoneNumber = useCallback(
    async (params?: RemoveUserPhoneNumberParams): Promise<string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      const res = await withTurnkeyErrorHandling(
        () => client.removeUserPhoneNumber(params),
        () => logout(),
        callbacks,
        "Failed to remove user phone number",
      );
      if (res)
        await maybeRefreshUser({
          stampWith: params?.stampWith,
          ...(params?.organizationId && {
            organizationId: params.organizationId,
          }),
          ...(params?.userId && { userId: params.userId }),
        });
      return res;
    },
    [client, callbacks],
  );

  const updateUserName = useCallback(
    async (params: UpdateUserNameParams): Promise<string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      const res = await withTurnkeyErrorHandling(
        () => client.updateUserName(params),
        () => logout(),
        callbacks,
        "Failed to update user name",
      );
      if (res)
        await maybeRefreshUser({
          stampWith: params?.stampWith,
          ...(params?.organizationId && {
            organizationId: params.organizationId,
          }),
          ...(params?.userId && { userId: params.userId }),
        });
      return res;
    },
    [client, callbacks],
  );

  const addOauthProvider = useCallback(
    async (params: AddOauthProviderParams): Promise<string[]> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      const res = await withTurnkeyErrorHandling(
        () => client.addOauthProvider(params),
        () => logout(),
        callbacks,
        "Failed to add OAuth provider",
      );
      if (res)
        await maybeRefreshUser({
          stampWith: params?.stampWith,
          ...(params?.organizationId && {
            organizationId: params.organizationId,
          }),
          ...(params?.userId && { userId: params.userId }),
        });
      return res;
    },
    [client, callbacks],
  );

  const removeOauthProviders = useCallback(
    async (params: RemoveOauthProvidersParams): Promise<string[]> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      const res = await withTurnkeyErrorHandling(
        () => client.removeOauthProviders(params),
        () => logout(),
        callbacks,
        "Failed to remove OAuth providers",
      );
      if (res)
        await maybeRefreshUser({
          stampWith: params?.stampWith,
          ...(params?.organizationId && {
            organizationId: params.organizationId,
          }),
          ...(params?.userId && { userId: params.userId }),
        });
      return res;
    },
    [client, callbacks],
  );

  const addPasskey = useCallback(
    async (params?: AddPasskeyParams): Promise<string[]> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      const res = await withTurnkeyErrorHandling(
        () => client.addPasskey(params),
        () => logout(),
        callbacks,
        "Failed to add passkey",
      );
      if (res) {
        const updatedUser = await maybeRefreshUser({
          stampWith: params?.stampWith,
          ...(params?.organizationId && {
            organizationId: params.organizationId,
          }),
          ...(params?.userId && { userId: params.userId }),
        });
        await applyPasskeyScope(
          client,
          client.config.passkeyConfig,
          updatedUser,
          masterConfig?.auth?.scopePasskeyToUser,
        );
      }
      return res;
    },
    [
      client,
      callbacks,
      logout,
      masterConfig?.passkeyConfig,
      masterConfig?.auth?.scopePasskeyToUser,
    ],
  );

  const removePasskeys = useCallback(
    async (params: RemovePasskeyParams): Promise<string[]> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      const res = await withTurnkeyErrorHandling(
        () => client.removePasskeys(params),
        () => logout(),
        callbacks,
        "Failed to remove passkeys",
      );
      if (res)
        await maybeRefreshUser({
          stampWith: params?.stampWith,
          ...(params?.organizationId && {
            organizationId: params.organizationId,
          }),
          ...(params?.userId && { userId: params.userId }),
        });
      return res;
    },
    [client, callbacks],
  );

  const createWallet = useCallback(
    async (params: CreateWalletParams): Promise<string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      const res = await withTurnkeyErrorHandling(
        () => client.createWallet(params),
        () => logout(),
        callbacks,
        "Failed to create wallet",
      );
      const s = await getSession();
      if (res && s)
        await maybeRefreshWallets({
          stampWith: params?.stampWith,
          ...(params?.organizationId && {
            organizationId: params.organizationId,
          }),
        });
      return res;
    },
    [client, session, callbacks],
  );

  const createWalletAccounts = useCallback(
    async (params: CreateWalletAccountsParams): Promise<string[]> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      const res = await withTurnkeyErrorHandling(
        () => client.createWalletAccounts(params),
        () => logout(),
        callbacks,
        "Failed to create wallet accounts",
      );
      const s = await getSession();
      if (res && s)
        await maybeRefreshWallets({
          stampWith: params?.stampWith,
          ...(params?.organizationId && {
            organizationId: params.organizationId,
          }),
        });
      return res;
    },
    [client, session, callbacks],
  );

  const exportWallet = useCallback(
    async (params: ExportWalletParams): Promise<ExportBundle | string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );

      // Default: decrypt unless explicitly disabled
      const shouldDecrypt = params?.decrypt !== false;

      if (!shouldDecrypt) {
        const res = await withTurnkeyErrorHandling(
          () =>
            client.exportWallet({
              walletId: params.walletId,
              targetPublicKey: params.targetPublicKey!,
              ...(params.organizationId && {
                organizationId: params.organizationId,
              }),
              ...(params.stampWith && { stampWith: params.stampWith }),
            }),
          () => logout(),
          callbacks,
          "Failed to export wallet",
        );
        const s = await getSession();
        if (res && s)
          await maybeRefreshWallets({
            stampWith: params?.stampWith,
            ...(params?.organizationId && {
              organizationId: params.organizationId,
            }),
          });
        return res;
      }

      // Decrypting path: generate P-256 keypair, export, then decrypt to mnemonic
      try {
        const { privateKey, publicKeyUncompressed } = generateP256KeyPair();
        const targetPublicKey = publicKeyUncompressed;

        const exportParams = {
          walletId: params.walletId,
          targetPublicKey,
          ...(params.organizationId && {
            organizationId: params.organizationId,
          }),
          ...(params.stampWith && { stampWith: params.stampWith }),
        };

        const bundle = await withTurnkeyErrorHandling(
          () => client.exportWallet(exportParams),
          () => logout(),
          callbacks,
          "Failed to export wallet",
        );

        const session = await getSession();

        const orgId = session?.organizationId;
        if (!orgId) {
          throw new TurnkeyError(
            "Missing organizationId in session for decryption",
            TurnkeyErrorCodes.INVALID_REQUEST,
          );
        }

        const mnemonic = await decryptExportBundle({
          exportBundle: bundle as string,
          embeddedKey: privateKey,
          organizationId: orgId,
          returnMnemonic: true,
          keyFormat: "HEXADECIMAL",
        });

        return mnemonic;
      } catch (error) {
        throw error;
      }
    },
    [client, session, callbacks],
  );

  const exportPrivateKey = useCallback(
    async (params: ExportPrivateKeyParams): Promise<ExportBundle | string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );

      const shouldDecrypt = params?.decrypt !== false;
      if (!shouldDecrypt) {
        const res = await withTurnkeyErrorHandling(
          () =>
            client.exportPrivateKey({
              privateKeyId: params.privateKeyId,
              targetPublicKey: params.targetPublicKey!,
              ...(params.organizationId && {
                organizationId: params.organizationId,
              }),
              ...(params.stampWith && { stampWith: params.stampWith }),
            }),
          () => logout(),
          callbacks,
          "Failed to export private key",
        );
        return res;
      }

      try {
        const { privateKey, publicKeyUncompressed } = generateP256KeyPair();
        const targetPublicKey = publicKeyUncompressed;

        const exportParams = {
          privateKeyId: params.privateKeyId,
          targetPublicKey,
          ...(params.organizationId && {
            organizationId: params.organizationId,
          }),
          ...(params.stampWith && { stampWith: params.stampWith }),
        };

        const bundle = await withTurnkeyErrorHandling(
          () => client.exportPrivateKey(exportParams),
          () => logout(),
          callbacks,
          "Failed to export private key",
        );

        const session = await getSession();
        const orgId = session?.organizationId;
        if (!orgId) {
          throw new TurnkeyError(
            "Missing organizationId in session for decryption",
            TurnkeyErrorCodes.INVALID_REQUEST,
          );
        }

        const rawPrivateKey = await decryptExportBundle({
          exportBundle: bundle as string,
          embeddedKey: privateKey,
          organizationId: orgId,
          returnMnemonic: false,
          keyFormat: "HEXADECIMAL",
        });

        return rawPrivateKey;
      } catch (error) {
        throw error;
      }
    },
    [client, callbacks],
  );

  const exportWalletAccount = useCallback(
    async (
      params: ExportWalletAccountParams,
    ): Promise<ExportBundle | string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );

      const shouldDecrypt = params?.decrypt !== false;
      if (!shouldDecrypt) {
        const res = await withTurnkeyErrorHandling(
          () =>
            client.exportWalletAccount({
              address: params.address,
              targetPublicKey: params.targetPublicKey!,
              ...(params.organizationId && {
                organizationId: params.organizationId,
              }),
              ...(params.stampWith && { stampWith: params.stampWith }),
            }),
          () => logout(),
          callbacks,
          "Failed to export wallet accounts",
        );
        return res;
      }

      try {
        const { privateKey, publicKeyUncompressed } = generateP256KeyPair();
        const targetPublicKey = publicKeyUncompressed;

        const exportParams = {
          address: params.address,
          targetPublicKey,
          ...(params.organizationId && {
            organizationId: params.organizationId,
          }),
          ...(params.stampWith && { stampWith: params.stampWith }),
        };

        const bundle = await withTurnkeyErrorHandling(
          () => client.exportWalletAccount(exportParams),
          () => logout(),
          callbacks,
          "Failed to export wallet accounts",
        );

        const session = await getSession();
        const orgId = session?.organizationId;
        if (!orgId) {
          throw new TurnkeyError(
            "Missing organizationId in session for decryption",
            TurnkeyErrorCodes.INVALID_REQUEST,
          );
        }

        const decryptedKey = await decryptExportBundle({
          exportBundle: bundle as string,
          embeddedKey: privateKey,
          organizationId: orgId,
          returnMnemonic: false,
          keyFormat: "HEXADECIMAL",
        });

        return decryptedKey;
      } catch (error) {
        throw error;
      }
    },
    [client, callbacks, masterConfig, session, user],
  );

  const importWallet = useCallback(
    async (params: ImportWalletParams): Promise<string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );

      const {
        mnemonic,
        walletName,
        accounts,
        organizationId,
        userId,
        stampWith,
      } = params;

      // Resolve org/user from params or current session
      const currentSession = await getSession();
      const effectiveOrgId = organizationId ?? currentSession?.organizationId;
      const effectiveUserId = userId ?? currentSession?.userId;
      if (!effectiveOrgId || !effectiveUserId) {
        throw new TurnkeyError(
          "Missing organizationId or userId for wallet import",
          TurnkeyErrorCodes.INVALID_REQUEST,
        );
      }

      // Step 1: init import to obtain importBundle
      const initRes = await withTurnkeyErrorHandling(
        () =>
          client.httpClient?.initImportWallet(
            {
              organizationId: effectiveOrgId,
              userId: effectiveUserId,
            },
            stampWith,
          ),
        () => logout(),
        callbacks,
        "Failed to init wallet import",
      );

      const importBundle = initRes?.importBundle;
      if (!importBundle) {
        throw new TurnkeyError(
          "Failed to retrieve import bundle",
          TurnkeyErrorCodes.IMPORT_WALLET_ERROR,
        );
      }

      // Step 2: encrypt mnemonic to encryptedBundle
      const encryptedBundle = await encryptWalletToBundle({
        mnemonic,
        importBundle,
        userId: effectiveUserId,
        organizationId: effectiveOrgId,
      });

      // Step 3: call importWallet with encrypted bundle
      const res = await withTurnkeyErrorHandling(
        () =>
          client.importWallet({
            encryptedBundle,
            walletName,
            ...(accounts && { accounts }),
            organizationId: effectiveOrgId,
            userId: effectiveUserId,
            ...(stampWith && { stampWith }),
          }),
        () => logout(),
        callbacks,
        "Failed to import wallet",
      );

      // Refresh state after import
      if (res)
        await maybeRefreshWallets({
          ...(stampWith && { stampWith }),
          organizationId: effectiveOrgId,
          userId: effectiveUserId,
        });
      return res;
    },
    [client, callbacks, masterConfig, session, user],
  );

  const importPrivateKey = useCallback(
    async (params: ImportPrivateKeyParams): Promise<string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );

      const {
        privateKey,
        privateKeyName,
        addressFormats,
        curve,
        keyFormat = "HEXADECIMAL",
        organizationId,
        userId,
        stampWith,
      } = params;

      // Resolve org/user
      const currentSession = await getSession();
      const effectiveOrgId = organizationId ?? currentSession?.organizationId;
      const effectiveUserId = userId ?? currentSession?.userId;
      if (!effectiveOrgId || !effectiveUserId) {
        throw new TurnkeyError(
          "Missing organizationId or userId for private key import",
          TurnkeyErrorCodes.INVALID_REQUEST,
        );
      }

      // Init import to get bundle
      const initRes = await withTurnkeyErrorHandling(
        () =>
          client.httpClient?.initImportPrivateKey(
            {
              organizationId: effectiveOrgId,
              userId: effectiveUserId,
            },
            stampWith,
          ),
        () => logout(),
        callbacks,
        "Failed to init private key import",
      );

      const importBundle = initRes?.importBundle;
      if (!importBundle) {
        throw new TurnkeyError(
          "Failed to retrieve import bundle",
          TurnkeyErrorCodes.IMPORT_WALLET_ERROR,
        );
      }

      // Encrypt provided private key to bundle
      const encryptedBundle = await encryptPrivateKeyToBundle({
        privateKey,
        keyFormat,
        importBundle,
        userId: effectiveUserId,
        organizationId: effectiveOrgId,
      });

      // Import
      const res = await withTurnkeyErrorHandling(
        () =>
          client.importPrivateKey({
            encryptedBundle,
            privateKeyName,
            addressFormats,
            curve: curve ?? "CURVE_SECP256K1",
            organizationId: effectiveOrgId,
            userId: effectiveUserId,
            ...(stampWith && { stampWith }),
          }),
        () => logout(),
        callbacks,
        "Failed to import private key",
      );
      return res;
    },
    [client, callbacks, masterConfig, session, user],
  );

  const deleteSubOrganization = useCallback(
    async (
      params?: DeleteSubOrganizationParams,
    ): Promise<TDeleteSubOrganizationResponse> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.deleteSubOrganization(params),
        () => logout(),
        callbacks,
        "Failed to delete sub-organization",
      );
    },
    [client, callbacks, masterConfig, session, user],
  );

  const storeSession = useCallback(
    async (params: StoreSessionParams): Promise<void> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      await withTurnkeyErrorHandling(
        () => client.storeSession(params),
        () => logout(),
        callbacks,
        "Failed to store session",
      );
      const sessionKey = await getActiveSessionKey();
      const session = await getSession({
        ...(sessionKey && { sessionKey }),
      });

      if (session && sessionKey)
        await scheduleSessionExpiration({ sessionKey, expiry: session.expiry });

      const allSessions = await getAllSessions();

      setSession(session);
      setAllSessions(allSessions);

      const nextUser = await maybeRefreshUser();
      await maybeRefreshWallets();
      if (client)
        await applyPasskeyScope(
          client,
          client.config.passkeyConfig,
          nextUser,
          masterConfig?.auth?.scopePasskeyToUser,
        );
    },
    [client, callbacks, masterConfig, session, user],
  );

  const clearSession = useCallback(
    async (params?: ClearSessionParams): Promise<void> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      const activeSessionKey = await client.getActiveSessionKey();
      await withTurnkeyErrorHandling(
        async () => client.clearSession(params),
        () => logout(),
        callbacks,
        "Failed to clear session",
      );
      const sessionKey = params?.sessionKey ?? activeSessionKey;
      if (!sessionKey) return;
      if (!params?.sessionKey || params.sessionKey === activeSessionKey) {
        setSession(undefined);
        setUser(undefined);
        setWallets([]);
        await resetPasskeyScope(client, client.config.passkeyConfig);
      }
      clearSessionTimeouts([sessionKey]);
      // clear only the cleared session from allSessions
      const newAllSessions = { ...allSessions };
      if (newAllSessions) {
        delete newAllSessions[sessionKey];
      }
      setAllSessions(newAllSessions);
      return;
    },
    [client, callbacks, session, user, masterConfig],
  );

  const clearAllSessions = useCallback(async (): Promise<void> => {
    if (!client)
      throw new TurnkeyError(
        "Client is not initialized.",
        TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
      );
    setSession(undefined);
    setAllSessions(undefined);
    setUser(undefined);
    setWallets([]);
    clearSessionTimeouts();
    await withTurnkeyErrorHandling(
      () => client.clearAllSessions(),
      () => logout(),
      callbacks,
      "Failed to clear all sessions",
    );
    await resetPasskeyScope(client, client.config.passkeyConfig);
  }, [client, callbacks, session, user, masterConfig]);

  const refreshSession = useCallback(
    async (
      params?: RefreshSessionParams,
    ): Promise<TStampLoginResponse | undefined> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }

      const activeSessionKey = await client.getActiveSessionKey();
      if (!activeSessionKey) {
        throw new TurnkeyError(
          "No active session found.",
          TurnkeyErrorCodes.NO_SESSION_FOUND,
        );
      }

      const sessionKey = params?.sessionKey ?? activeSessionKey;

      const res = await withTurnkeyErrorHandling(
        () => client.refreshSession({ ...params }),
        () => logout(),
        callbacks,
        "Failed to refresh session",
      );
      const session = await getSession({ sessionKey });

      if (session && sessionKey) {
        await scheduleSessionExpiration({
          sessionKey,
          expiry: session.expiry,
          ...(params?.expirationSeconds && {
            expirationSeconds: params?.expirationSeconds,
          }),
        });
      }

      const allSessions = await getAllSessions();
      setSession(session);
      setAllSessions(allSessions);
      return res;
    },
    [client, callbacks, scheduleSessionExpiration, session, user, masterConfig],
  );

  const getSession = useCallback(
    async (params?: GetSessionParams): Promise<Session | undefined> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.getSession(params),
        () => logout(),
        callbacks,
        "Failed to get session",
      );
    },
    [client, callbacks, masterConfig, session, user],
  );

  const getAllSessions = useCallback(async (): Promise<
    Record<string, Session> | undefined
  > => {
    if (!client)
      throw new TurnkeyError(
        "Client is not initialized.",
        TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
      );
    return withTurnkeyErrorHandling(
      () => client.getAllSessions(),
      () => logout(),
      callbacks,
      "Failed to get all sessions",
    );
  }, [client, callbacks, masterConfig, session, user]);

  const setActiveSession = useCallback(
    async (params: SetActiveSessionParams): Promise<void> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      const session = await withTurnkeyErrorHandling(
        () => client.getSession({ sessionKey: params.sessionKey }),
        () => logout(),
        callbacks,
        "Failed to get session",
      );
      const s = await getSession();
      if (!s) {
        throw new TurnkeyError(
          "Session not found.",
          TurnkeyErrorCodes.NOT_FOUND,
        );
      }
      await withTurnkeyErrorHandling(
        () => client.setActiveSession(params),
        () => logout(),
        callbacks,
        "Failed to set active session",
      );
      setSession(session);
      await withTurnkeyErrorHandling(
        async () => {
          const nextUser = await maybeRefreshUser();
          await maybeRefreshWallets();
          if (client)
            await applyPasskeyScope(
              client,
              client.config.passkeyConfig,
              nextUser,
              masterConfig?.auth?.scopePasskeyToUser,
            );
        },
        () => logout(),
        callbacks,
        "Failed to refresh data after setting active session",
      );
      return;
    },
    [client, callbacks, session, user, masterConfig],
  );

  const getActiveSessionKey = useCallback(async (): Promise<
    string | undefined
  > => {
    if (!client)
      throw new TurnkeyError(
        "Client is not initialized.",
        TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
      );
    return withTurnkeyErrorHandling(
      () => client.getActiveSessionKey(),
      () => logout(),
      callbacks,
      "Failed to get active session key",
    );
  }, [client, callbacks, masterConfig, session, user]);

  const clearUnusedKeyPairs = useCallback(async (): Promise<void> => {
    if (!client)
      throw new TurnkeyError(
        "Client is not initialized.",
        TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
      );
    return withTurnkeyErrorHandling(
      () => client.clearUnusedKeyPairs(),
      () => logout(),
      callbacks,
      "Failed to clear unused key pairs",
    );
  }, [client, callbacks, masterConfig, session, user]);

  const createApiKeyPair = useCallback(
    async (params?: CreateApiKeyPairParams): Promise<string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.createApiKeyPair(params),
        () => logout(),
        callbacks,
        "Failed to create API key pair",
      );
    },
    [client, callbacks, session, user, masterConfig],
  );

  const deleteApiKeyPair = useCallback(
    async (params: DeleteApiKeyPairParams): Promise<void> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.deleteApiKeyPair(params),
        () => logout(),
        callbacks,
        "Failed to delete API key pair",
      );
    },
    [client, callbacks, session, user, masterConfig],
  );

  const signWithApiKey = useCallback(
    async (params: SignWithApiKeyParams): Promise<string> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.signWithApiKey(params),
        () => logout(),
        callbacks,
        "Failed to sign with API key",
      );
    },
    [client, callbacks, session, user, masterConfig],
  );

  const getProxyAuthConfig =
    useCallback(async (): Promise<ProxyTGetWalletKitConfigResponse> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.getProxyAuthConfig(),
        () => logout(),
        callbacks,
        "Failed to get proxy auth config",
      );
    }, [client, callbacks, masterConfig, session, user]);

  const verifyAppProofs = useCallback(
    async (params: VerifyAppProofsParams): Promise<void> => {
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      return withTurnkeyErrorHandling(
        () => client.verifyAppProofs(params),
        () => logout(),
        callbacks,
        "Failed to verify app proofs",
      );
    },
    [client, callbacks],
  );

  const refreshUser = useCallback(
    async (params?: RefreshUserParams): Promise<v1User | undefined> => {
      const { stampWith, organizationId, userId } = params || {};
      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      const user = await withTurnkeyErrorHandling(
        () =>
          fetchUser({
            stampWith,
            ...(organizationId && { organizationId }),
            ...(userId && { userId }),
          }),
        () => logout(),
        callbacks,
        "Failed to refresh user",
      );
      if (user) {
        setUser(user);
      }
      return user;
    },
    [client, callbacks, fetchUser, session, user],
  );

  /**
   * @internal
   * Auto-refresh user only if enabled in config. This is only used internally.
   *
   * @param params.organizationId - organization ID to specify the sub-organization (defaults to the current session's organizationId).
   * @param params.userId - user ID to fetch specific user details (defaults to the current session's userId).
   * @param params.stampWith - fallback stamper, only used when there is no valid session.
   * @returns A promise that resolves when the user is refreshed, or does nothing if auto-refresh is disabled
   */
  const maybeRefreshUser = useCallback(
    async (params?: RefreshUserParams): Promise<v1User | undefined> => {
      if (!masterConfig?.autoRefreshManagedState) return undefined;

      const activeSession = await getSession();
      const stampWith = resolveRefreshStamper(activeSession, params?.stampWith);

      return refreshUser({
        ...params,
        stampWith,
      });
    },
    [masterConfig, refreshUser, getSession],
  );

  const refreshWallets = useCallback(
    async (params?: RefreshWalletsParams): Promise<Wallet[]> => {
      const { stampWith, organizationId, userId } = params || {};

      if (!client)
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );

      // we refresh the wallet providers first so that the walletProviders state
      // stays in sync (e.g. a fresh WalletConnect uri after a disconnect)
      const walletProviders =
        masterConfig?.walletConfig?.features?.auth ||
        masterConfig?.walletConfig?.features?.connecting
          ? await withTurnkeyErrorHandling(
              () => fetchWalletProviders(),
              undefined,
              callbacks,
              "Failed to refresh wallets",
            )
          : undefined;

      const wallets = await withTurnkeyErrorHandling(
        () =>
          fetchWallets({
            stampWith,
            ...(walletProviders && { walletProviders }),
            ...(organizationId && { organizationId }),
            ...(userId && { userId }),
          }),
        () => logout(),
        callbacks,
        "Failed to refresh wallets",
      );
      if (wallets) {
        setWallets(wallets);
      }

      return wallets;
    },
    [
      client,
      callbacks,
      fetchWallets,
      session,
      user,
      fetchWalletProviders,
      masterConfig,
    ],
  );

  /**
   * @internal
   * Auto-refresh wallets only if enabled in config. This is only used internally.
   *
   * @param params.organizationId - organization ID to specify the sub-organization (defaults to the current session's organizationId).
   * @param params.userId - user ID to fetch specific user details (defaults to the current session's userId).
   * @param params.stampWith - fallback stamper, only used when there is no valid session.
   * @returns A promise that resolves to an array of wallets, or an empty array if auto-refresh is disabled
   */
  const maybeRefreshWallets = useCallback(
    async (params?: RefreshWalletsParams): Promise<Wallet[]> => {
      if (!masterConfig?.autoRefreshManagedState) return [];

      const activeSession = await getSession();
      const stampWith = resolveRefreshStamper(activeSession, params?.stampWith);

      return refreshWallets({
        ...params,
        stampWith,
      });
    },
    [masterConfig, refreshWallets, getSession],
  );

  const connectWalletAccount = useCallback(
    async (walletProvider: WalletProvider): Promise<WalletAccount> => {
      if (!client) {
        throw new TurnkeyError(
          "Client is not initialized.",
          TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
        );
      }

      return withTurnkeyErrorHandling(
        async () => {
          const address = await client.connectWalletAccount(walletProvider);

          let connectedWallets: Wallet[];

          const s = await getSession();
          if (s) {
            connectedWallets = await maybeRefreshWallets();
          } else {
            connectedWallets = await fetchWallets({ connectedOnly: true });
          }

          const connected = connectedWallets.filter(
            (w): w is ConnectedWallet => w.source === WalletSource.Connected,
          );

          const matchedAccount = connected
            .flatMap((w) => w.accounts)
            .find((a) => a.address === address);

          if (!matchedAccount) {
            throw new TurnkeyError(
              `No connected wallet account found for address: ${address}`,
              TurnkeyErrorCodes.NO_WALLET_FOUND,
            );
          }

          return matchedAccount;
        },
        () => logout(),
        callbacks,
        "Failed to connect wallet account",
      );
    },
    [client, callbacks, getSession, logout, maybeRefreshWallets, fetchWallets],
  );

  const setMfaHandler = useCallback(
    (handler: ((context: MfaContext) => Promise<void>) | undefined) => {
      mfaHandlerRef.current = handler;

      // Apply immediately if the client is ready.
      // When a custom handler is set, route the httpClient's MFA callback to it.
      // When cleared, restore the default httpClient behavior (no onMfaRequired callback).
      if (client) {
        client.httpClient.config.onMfaRequired = handler
          ? async (ctx) => {
              await handler(ctx);
            }
          : undefined;
      }
    },
    [client],
  );

  const handleDiscordOauth = useCallback(
    async (params?: HandleDiscordOauthParams): Promise<void> => {
      const {
        primaryClientId: paramClientId,
        secondaryClientIds: paramSecondaryClientIds,
      } = params || {};
      const settings = oauthSettings.discord;
      const clientId = paramClientId ?? settings.clientId;
      const secondaryClientIds =
        paramSecondaryClientIds ?? settings.secondaryClientIds;
      const { redirectUri, appScheme: scheme } = settings;
      try {
        if (!masterConfig) {
          throw new TurnkeyError(
            "Config is not ready yet!",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        if (!clientId) {
          throw new TurnkeyError(
            "Discord Client ID is not configured.",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        if (!redirectUri) {
          throw new TurnkeyError(
            "OAuth Redirect URI is not configured.",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        if (!scheme) {
          throw new TurnkeyError(
            "Missing appScheme. Please set auth.oauth.appScheme.",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        // Create key pair and generate nonce
        const publicKey = await createApiKeyPair();
        if (!publicKey) {
          throw new TurnkeyError(
            "Failed to create public key for OAuth.",
            TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
          );
        }
        const nonce = bytesToHex(sha256(publicKey));

        // Generate PKCE challenge pair and store verifier
        const { verifier, codeChallenge } = await generateChallengePair();
        await storePKCEVerifier(OAuthProviders.DISCORD, verifier);

        // Build OAuth URL (direct Discord URL, not proxy)
        const discordAuthUrl = await buildOAuthUrl({
          provider: OAuthProviders.DISCORD,
          clientId,
          redirectUri,
          publicKey,
          nonce,
          codeChallenge,
          useOauthProxyOrigin: false,
        });

        if (!(await InAppBrowser.isAvailable())) {
          throw new TurnkeyError(
            "InAppBrowser is not available",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        const result = await InAppBrowser.openAuth(discordAuthUrl, scheme, {
          dismissButtonStyle: "cancel",
          animated: true,
          modalPresentationStyle: "fullScreen",
          modalTransitionStyle: "coverVertical",
          modalEnabled: true,
          enableBarCollapsing: false,
          showTitle: true,
          enableUrlBarHiding: true,
          enableDefaultShare: true,
        });

        if (!result || result.type !== "success" || !result.url) {
          throw new TurnkeyError(
            "OAuth flow did not complete successfully",
            TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
          );
        }

        // Parse the deep link result
        const parsed = await parseInAppBrowserResult(result.url);
        if (!parsed.authCode) {
          throw new TurnkeyError(
            "Missing authorization code from Discord OAuth",
            TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
          );
        }

        // Handle PKCE flow: exchange code for token and complete
        await handlePKCEFlow({
          provider: OAuthProviders.DISCORD,
          publicKey,
          authCode: parsed.authCode,
          ...(parsed.sessionKey && { sessionKey: parsed.sessionKey }),
          ...(callbacks && { callbacks }),
          completeOauth: (params) => {
            const existingCreateSubOrgParams =
              masterConfig?.auth?.createSuborgParams?.oauth;
            const secondaryProviders = buildSecondaryOauthProviders(
              params.oidcToken,
              params.providerName ?? OAuthProviders.DISCORD,
              secondaryClientIds,
            );
            return completeOauth({
              ...params,
              ...(secondaryProviders.length > 0 && {
                createSubOrgParams: {
                  ...existingCreateSubOrgParams,
                  oauthProviders: [
                    ...(existingCreateSubOrgParams?.oauthProviders ?? []),
                    ...secondaryProviders,
                  ],
                },
              }),
            });
          },
          exchangeCodeForToken: async (codeVerifier) => {
            if (!client) {
              throw new TurnkeyError(
                "Client is not initialized.",
                TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
              );
            }
            const oidcToken = await client.exchangeOauth2Code({
              provider: "OAUTH2_PROVIDER_DISCORD",
              authCode: parsed.authCode!,
              redirectUri,
              codeVerifier,
              clientId,
              nonce,
            });
            // Set the attested stamper with the oidcToken
            await client.overrideAttestedStamper({ oidcToken, publicKey });
            return oidcToken;
          },
        });
        return;
      } catch (error) {
        throw error;
      }
    },
    [client, callbacks, masterConfig, session, user],
  );

  const handleXOauth = useCallback(
    async (params?: HandleXOauthParams): Promise<void> => {
      const {
        primaryClientId: paramClientId,
        secondaryClientIds: paramSecondaryClientIds,
      } = params || {};
      const settings = oauthSettings.x;
      const clientId = paramClientId ?? settings.clientId;
      const secondaryClientIds =
        paramSecondaryClientIds ?? settings.secondaryClientIds;
      const { redirectUri, appScheme: scheme } = settings;
      try {
        if (!masterConfig) {
          throw new TurnkeyError(
            "Config is not ready yet!",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        if (!clientId) {
          throw new TurnkeyError(
            "Twitter Client ID is not configured.",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        if (!redirectUri) {
          throw new TurnkeyError(
            "OAuth Redirect URI is not configured.",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        if (!scheme) {
          throw new TurnkeyError(
            "Missing appScheme. Please set auth.oauth.appScheme.",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        const publicKey = await createApiKeyPair();
        if (!publicKey) {
          throw new TurnkeyError(
            "Failed to create public key for OAuth.",
            TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
          );
        }
        const nonce = bytesToHex(sha256(publicKey));

        // Generate PKCE challenge pair and store verifier
        const { verifier, codeChallenge } = await generateChallengePair();
        await storePKCEVerifier(OAuthProviders.X, verifier);

        // Build OAuth URL (direct X/Twitter URL, not proxy)
        const twitterAuthUrl = await buildOAuthUrl({
          provider: OAuthProviders.X,
          clientId,
          redirectUri,
          publicKey,
          nonce,
          codeChallenge,
          useOauthProxyOrigin: false,
        });

        if (!(await InAppBrowser.isAvailable())) {
          throw new TurnkeyError(
            "InAppBrowser is not available",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        const result = await InAppBrowser.openAuth(twitterAuthUrl, scheme, {
          dismissButtonStyle: "cancel",
          animated: true,
          modalPresentationStyle: "fullScreen",
          modalTransitionStyle: "coverVertical",
          modalEnabled: true,
          enableBarCollapsing: false,
          showTitle: true,
          enableUrlBarHiding: true,
          enableDefaultShare: true,
        });

        if (!result || result.type !== "success" || !result.url) {
          throw new TurnkeyError(
            "OAuth flow did not complete successfully",
            TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
          );
        }

        // Parse the deep link result
        const parsed = await parseInAppBrowserResult(result.url);
        if (!parsed.authCode) {
          throw new TurnkeyError(
            "Missing authorization code from Twitter OAuth",
            TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
          );
        }

        // Handle PKCE flow: exchange code for token and complete
        await handlePKCEFlow({
          provider: OAuthProviders.X,
          publicKey,
          authCode: parsed.authCode,
          ...(parsed.sessionKey && { sessionKey: parsed.sessionKey }),
          ...(callbacks && { callbacks }),
          completeOauth: (params) => {
            const existingCreateSubOrgParams =
              masterConfig?.auth?.createSuborgParams?.oauth;
            const secondaryProviders = buildSecondaryOauthProviders(
              params.oidcToken,
              params.providerName ?? OAuthProviders.X,
              secondaryClientIds,
            );
            return completeOauth({
              ...params,
              ...(secondaryProviders.length > 0 && {
                createSubOrgParams: {
                  ...existingCreateSubOrgParams,
                  oauthProviders: [
                    ...(existingCreateSubOrgParams?.oauthProviders ?? []),
                    ...secondaryProviders,
                  ],
                },
              }),
            });
          },
          exchangeCodeForToken: async (codeVerifier) => {
            if (!client) {
              throw new TurnkeyError(
                "Client is not initialized.",
                TurnkeyErrorCodes.CLIENT_NOT_INITIALIZED,
              );
            }
            const oidcToken = await client.exchangeOauth2Code({
              provider: "OAUTH2_PROVIDER_X",
              authCode: parsed.authCode!,
              redirectUri,
              codeVerifier,
              clientId,
              nonce,
            });
            // Set the attested stamper with the oidcToken before any
            // completion callback runs, so custom callbacks also use the
            // OIDC attested scheme
            await client.overrideAttestedStamper({ oidcToken, publicKey });
            return oidcToken;
          },
        });
        return;
      } catch (error) {
        throw error;
      }
    },
    [client, callbacks, masterConfig, session, user],
  );

  const handleGoogleOauth = useCallback(
    async (params?: HandleGoogleOauthParams): Promise<void> => {
      const {
        primaryClientId: paramClientId,
        secondaryClientIds: paramSecondaryClientIds,
      } = params || {};
      const settings = oauthSettings.google;
      const clientId = paramClientId?.webClientId ?? settings.clientId;
      const secondaryClientIds =
        paramSecondaryClientIds ?? settings.secondaryClientIds;
      const { redirectUri, appScheme: scheme } = settings;

      try {
        if (!masterConfig) {
          throw new TurnkeyError(
            "Config is not ready yet!",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        if (!clientId) {
          throw new TurnkeyError(
            "Google Client ID is not configured.",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        if (!redirectUri) {
          throw new TurnkeyError(
            "OAuth Redirect URI is not configured.",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        if (!scheme) {
          throw new TurnkeyError(
            "Missing appScheme. Please set auth.oauth.appScheme.",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        const finalRedirectUri = `${redirectUri}?scheme=${encodeURIComponent(scheme)}`;

        // Create key pair and generate nonce
        const publicKey = await createApiKeyPair();
        if (!publicKey) {
          throw new TurnkeyError(
            "Failed to create public key for OAuth.",
            TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
          );
        }
        const nonce = bytesToHex(sha256(publicKey));

        // Build OAuth URL using Turnkey OAuth proxy
        const oauthUrl = await buildOAuthUrl({
          provider: OAuthProviders.GOOGLE,
          clientId,
          redirectUri: finalRedirectUri,
          publicKey,
          nonce,
          useOauthProxyOrigin: true,
        });

        if (!(await InAppBrowser.isAvailable())) {
          throw new TurnkeyError(
            "InAppBrowser is not available",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        const result = await InAppBrowser.openAuth(oauthUrl, scheme, {
          dismissButtonStyle: "cancel",
          animated: true,
          modalPresentationStyle: "fullScreen",
          modalTransitionStyle: "coverVertical",
          modalEnabled: true,
          enableBarCollapsing: false,
          showTitle: true,
          enableUrlBarHiding: true,
          enableDefaultShare: true,
        });

        if (!result || result.type !== "success" || !result.url) {
          throw new TurnkeyError(
            "OAuth flow did not complete successfully",
            TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
          );
        }

        // Parse the deep link result
        const parsed = await parseInAppBrowserResult(result.url);
        if (!parsed.idToken) {
          throw new TurnkeyError(
            "oidcToken not found in the response",
            TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
          );
        }

        // Set the attested stamper with the oidcToken
        await client?.overrideAttestedStamper({
          oidcToken: parsed.idToken,
          publicKey,
        });

        // Complete OAuth flow
        await completeOAuthFlow({
          provider: OAuthProviders.GOOGLE,
          publicKey,
          oidcToken: parsed.idToken,
          ...(parsed.sessionKey && { sessionKey: parsed.sessionKey }),
          ...(callbacks && { callbacks }),
          completeOauth: (params) => {
            const existingCreateSubOrgParams =
              masterConfig?.auth?.createSuborgParams?.oauth;
            const secondaryProviders = buildSecondaryOauthProviders(
              params.oidcToken,
              params.providerName ?? OAuthProviders.GOOGLE,
              secondaryClientIds,
            );
            return completeOauth({
              ...params,
              ...(secondaryProviders.length > 0 && {
                createSubOrgParams: {
                  ...existingCreateSubOrgParams,
                  oauthProviders: [
                    ...(existingCreateSubOrgParams?.oauthProviders ?? []),
                    ...secondaryProviders,
                  ],
                },
              }),
            });
          },
        });
        return;
      } catch (error) {
        throw error;
      }
    },
    [client, callbacks, masterConfig, session, user],
  );

  /**
   * @deprecated Use `handleAppleOauth` instead, which uses native Apple Sign-In on iOS
   * and falls back to web-based OAuth on Android.
   */
  const handleAppleWebOauth = useCallback(
    async (params?: HandleAppleOauthParams): Promise<void> => {
      const {
        primaryClientId: paramClientId,
        secondaryClientIds: paramSecondaryClientIds,
      } = params || {};
      const settings = oauthSettings.apple;
      const clientId = paramClientId?.serviceId ?? settings.serviceId;
      const secondaryClientIds =
        paramSecondaryClientIds ?? settings.secondaryClientIds;
      const { redirectUri, appScheme: scheme } = settings;

      try {
        if (!masterConfig) {
          throw new TurnkeyError(
            "Config is not ready yet!",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        if (!clientId) {
          throw new TurnkeyError(
            "Apple Client ID is not configured.",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        if (!redirectUri) {
          throw new TurnkeyError(
            "OAuth Redirect URI is not configured.",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        if (!scheme) {
          throw new TurnkeyError(
            "Missing appScheme. Please set auth.oauth.appScheme.",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        const finalRedirectUri = `${redirectUri}?scheme=${encodeURIComponent(scheme)}`;

        // Create key pair and generate nonce
        const publicKey = await createApiKeyPair();
        if (!publicKey) {
          throw new TurnkeyError(
            "Failed to create public key for OAuth.",
            TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
          );
        }
        const nonce = bytesToHex(sha256(publicKey));

        // Build OAuth URL using Turnkey OAuth proxy
        const oauthUrl = await buildOAuthUrl({
          provider: OAuthProviders.APPLE,
          clientId,
          redirectUri: finalRedirectUri,
          publicKey,
          nonce,
          useOauthProxyOrigin: true,
        });

        if (!(await InAppBrowser.isAvailable())) {
          throw new TurnkeyError(
            "InAppBrowser is not available",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        const result = await InAppBrowser.openAuth(oauthUrl, scheme, {
          dismissButtonStyle: "cancel",
          animated: true,
          modalPresentationStyle: "fullScreen",
          modalTransitionStyle: "coverVertical",
          modalEnabled: true,
          enableBarCollapsing: false,
          showTitle: true,
          enableUrlBarHiding: true,
          enableDefaultShare: true,
        });

        if (!result || result.type !== "success" || !result.url) {
          throw new TurnkeyError(
            "OAuth flow did not complete successfully",
            TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
          );
        }

        // Parse the deep link result
        const parsed = await parseInAppBrowserResult(result.url);
        if (!parsed.idToken) {
          throw new TurnkeyError(
            "oidcToken not found in the response",
            TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
          );
        }

        // Set the attested stamper with the oidcToken before any completion
        // callback runs, so custom callbacks also use the OIDC attested scheme
        await client?.overrideAttestedStamper({
          oidcToken: parsed.idToken,
          publicKey,
        });

        // Complete OAuth flow
        await completeOAuthFlow({
          provider: OAuthProviders.APPLE,
          publicKey,
          oidcToken: parsed.idToken,
          ...(parsed.sessionKey && { sessionKey: parsed.sessionKey }),
          ...(callbacks && { callbacks }),
          completeOauth: (params) => {
            const existingCreateSubOrgParams =
              masterConfig?.auth?.createSuborgParams?.oauth;
            const secondaryProviders = buildSecondaryOauthProviders(
              params.oidcToken,
              params.providerName ?? OAuthProviders.APPLE,
              secondaryClientIds,
            );
            return completeOauth({
              ...params,
              ...(secondaryProviders.length > 0 && {
                createSubOrgParams: {
                  ...existingCreateSubOrgParams,
                  oauthProviders: [
                    ...(existingCreateSubOrgParams?.oauthProviders ?? []),
                    ...secondaryProviders,
                  ],
                },
              }),
            });
          },
        });
        return;
      } catch (error) {
        throw error;
      }
    },
    [client, callbacks, masterConfig, session, user],
  );

  const handleAppleOauth = useCallback(
    async (params?: HandleAppleOauthParams): Promise<void> => {
      const {
        primaryClientId: paramClientId,
        secondaryClientIds: paramSecondaryClientIds,
      } = params || {};
      const settings = oauthSettings.apple;
      const serviceId = paramClientId?.serviceId ?? settings.serviceId;
      const iosBundleId = paramClientId?.iosBundleId ?? settings.iosBundleId;
      const secondaryClientIds =
        paramSecondaryClientIds ?? settings.secondaryClientIds;
      const { redirectUri, appScheme: scheme } = settings;

      try {
        if (!masterConfig) {
          throw new TurnkeyError(
            "Config is not ready yet!",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        // Create key pair and generate nonce
        const publicKey = await createApiKeyPair();
        if (!publicKey) {
          throw new TurnkeyError(
            "Failed to create public key for OAuth.",
            TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
          );
        }

        if (Platform.OS === "ios") {
          // iOS: Use native Apple Sign-In
          const { appleAuth } = await import(
            "@invertase/react-native-apple-authentication"
          );

          // Apple's native flow SHA256-hashes the nonce internally, so pass
          // the raw publicKey so the token nonce ends up as sha256(publicKey).
          const appleAuthResponse = await appleAuth.performRequest({
            requestedOperation: appleAuth.Operation.LOGIN,
            requestedScopes: [appleAuth.Scope.FULL_NAME, appleAuth.Scope.EMAIL],
            nonce: publicKey,
          });

          const oidcToken = appleAuthResponse.identityToken;
          if (!oidcToken) {
            throw new TurnkeyError(
              "Apple Sign-In did not return an identity token.",
              TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
            );
          }

          // Set the attested stamper with the oidcToken
          await client?.overrideAttestedStamper({ oidcToken, publicKey });

          // On iOS, the native flow uses the bundle ID as the audience.
          // The serviceId (web/Android client ID) is added as a secondary provider.
          const allSecondaryClientIds = serviceId
            ? [serviceId, ...secondaryClientIds]
            : secondaryClientIds;

          await completeOAuthFlow({
            provider: OAuthProviders.APPLE,
            publicKey,
            oidcToken,
            ...(callbacks && { callbacks }),
            completeOauth: (completionParams) => {
              const existingCreateSubOrgParams =
                masterConfig?.auth?.createSuborgParams?.oauth;
              const secondaryProviders = buildSecondaryOauthProviders(
                completionParams.oidcToken,
                completionParams.providerName ?? OAuthProviders.APPLE,
                allSecondaryClientIds,
              );
              return completeOauth({
                ...completionParams,
                ...(secondaryProviders.length > 0 && {
                  createSubOrgParams: {
                    ...existingCreateSubOrgParams,
                    oauthProviders: [
                      ...(existingCreateSubOrgParams?.oauthProviders ?? []),
                      ...secondaryProviders,
                    ],
                  },
                }),
              });
            },
          });
        } else {
          // Android: Use web-based Apple OAuth via appleAuthAndroid
          if (!serviceId) {
            throw new TurnkeyError(
              "Apple Services ID is not configured.",
              TurnkeyErrorCodes.INVALID_CONFIGURATION,
            );
          }

          if (!redirectUri) {
            throw new TurnkeyError(
              "OAuth Redirect URI is not configured.",
              TurnkeyErrorCodes.INVALID_CONFIGURATION,
            );
          }

          if (!scheme) {
            throw new TurnkeyError(
              "Missing appScheme. Please set auth.oauth.appScheme.",
              TurnkeyErrorCodes.INVALID_CONFIGURATION,
            );
          }

          // Normalize the redirect URI the same way the Turnkey OAuth proxy does
          // (e.g. https://host?x=1 -> https://host/?x=1) so it matches what's
          // registered in the Apple developer dashboard.
          const finalRedirectUri = new URL(
            `${redirectUri}?scheme=${encodeURIComponent(scheme)}`,
          ).toString();

          const { appleAuthAndroid } = await import(
            "@invertase/react-native-apple-authentication"
          );

          // Apple's native flow SHA256-hashes the nonce internally, so pass
          // the raw publicKey so the token nonce ends up as sha256(publicKey).
          appleAuthAndroid.configure({
            clientId: serviceId,
            redirectUri: finalRedirectUri,
            responseType: appleAuthAndroid.ResponseType.ALL,
            scope: appleAuthAndroid.Scope.ALL,
            nonce: publicKey,
          });

          const androidResponse = await appleAuthAndroid.signIn();
          const oidcToken = androidResponse?.id_token;
          if (!oidcToken) {
            throw new TurnkeyError(
              "Apple Sign-In did not return an identity token.",
              TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
            );
          }

          // Set the attested stamper with the oidcToken before any completion
          // callback runs, so custom callbacks also use the OIDC attested scheme
          await client?.overrideAttestedStamper({ oidcToken, publicKey });

          // On Android, the serviceId is used directly in the OAuth flow.
          // The iosBundleId is added as a secondary provider.
          const allSecondaryClientIds = iosBundleId
            ? [iosBundleId, ...secondaryClientIds]
            : secondaryClientIds;

          await completeOAuthFlow({
            provider: OAuthProviders.APPLE,
            publicKey,
            oidcToken,
            ...(callbacks && { callbacks }),
            completeOauth: (completionParams) => {
              const existingCreateSubOrgParams =
                masterConfig?.auth?.createSuborgParams?.oauth;
              const secondaryProviders = buildSecondaryOauthProviders(
                completionParams.oidcToken,
                completionParams.providerName ?? OAuthProviders.APPLE,
                allSecondaryClientIds,
              );
              return completeOauth({
                ...completionParams,
                ...(secondaryProviders.length > 0 && {
                  createSubOrgParams: {
                    ...existingCreateSubOrgParams,
                    oauthProviders: [
                      ...(existingCreateSubOrgParams?.oauthProviders ?? []),
                      ...secondaryProviders,
                    ],
                  },
                }),
              });
            },
          });
        }
        return;
      } catch (error) {
        throw error;
      }
    },
    [client, callbacks, masterConfig, session, user],
  );

  const handleFacebookOauth = useCallback(
    async (params?: HandleFacebookOauthParams): Promise<void> => {
      const {
        primaryClientId: paramClientId,
        secondaryClientIds: paramSecondaryClientIds,
      } = params || {};
      const settings = oauthSettings.facebook;
      const clientId = paramClientId ?? settings.clientId;
      const secondaryClientIds =
        paramSecondaryClientIds ?? settings.secondaryClientIds;
      const { redirectUri, appScheme: scheme } = settings;

      try {
        if (!masterConfig) {
          throw new TurnkeyError(
            "Config is not ready yet!",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        if (!clientId) {
          throw new TurnkeyError(
            "Facebook Client ID is not configured.",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        if (!redirectUri) {
          throw new TurnkeyError(
            "OAuth Redirect URI is not configured.",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        if (!scheme) {
          throw new TurnkeyError(
            "Missing appScheme. Please set auth.oauth.appScheme.",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        const finalRedirectUri = `${redirectUri}?scheme=${encodeURIComponent(scheme)}`;

        // Create key pair and generate nonce
        const publicKey = await createApiKeyPair();
        if (!publicKey) {
          throw new TurnkeyError(
            "Failed to create public key for OAuth.",
            TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
          );
        }
        const nonce = bytesToHex(sha256(publicKey));

        // Generate PKCE challenge pair and store verifier
        const { verifier, codeChallenge } = await generateChallengePair();
        await storePKCEVerifier(OAuthProviders.FACEBOOK, verifier);

        // Build OAuth URL using Turnkey OAuth proxy
        const oauthUrl = await buildOAuthUrl({
          provider: OAuthProviders.FACEBOOK,
          clientId,
          redirectUri: finalRedirectUri,
          publicKey,
          nonce,
          codeChallenge,
          useOauthProxyOrigin: true,
        });

        if (!(await InAppBrowser.isAvailable())) {
          throw new TurnkeyError(
            "InAppBrowser is not available",
            TurnkeyErrorCodes.INVALID_CONFIGURATION,
          );
        }

        const result = await InAppBrowser.openAuth(oauthUrl, scheme, {
          dismissButtonStyle: "cancel",
          animated: true,
          modalPresentationStyle: "fullScreen",
          modalTransitionStyle: "coverVertical",
          modalEnabled: true,
          enableBarCollapsing: false,
          showTitle: true,
          enableUrlBarHiding: true,
          enableDefaultShare: true,
        });

        if (!result || result.type !== "success" || !result.url) {
          throw new TurnkeyError(
            "OAuth flow did not complete successfully",
            TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
          );
        }

        // Parse the deep link result
        const parsed = await parseInAppBrowserResult(result.url);
        if (!parsed.authCode) {
          throw new TurnkeyError(
            "Missing authorization code from Facebook OAuth",
            TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
          );
        }

        // Handle PKCE flow: exchange code for token and complete
        await handlePKCEFlow({
          provider: OAuthProviders.FACEBOOK,
          publicKey,
          authCode: parsed.authCode,
          ...(parsed.sessionKey && { sessionKey: parsed.sessionKey }),
          ...(callbacks && { callbacks }),
          completeOauth: (params) => {
            const existingCreateSubOrgParams =
              masterConfig?.auth?.createSuborgParams?.oauth;
            const secondaryProviders = buildSecondaryOauthProviders(
              params.oidcToken,
              params.providerName ?? OAuthProviders.FACEBOOK,
              secondaryClientIds,
            );
            return completeOauth({
              ...params,
              ...(secondaryProviders.length > 0 && {
                createSubOrgParams: {
                  ...existingCreateSubOrgParams,
                  oauthProviders: [
                    ...(existingCreateSubOrgParams?.oauthProviders ?? []),
                    ...secondaryProviders,
                  ],
                },
              }),
            });
          },
          exchangeCodeForToken: async (codeVerifier) => {
            const tokenData = await exchangeCodeForToken(
              clientId,
              finalRedirectUri,
              parsed.authCode!,
              codeVerifier,
            );
            const idToken = tokenData?.id_token as string;
            if (!idToken) {
              throw new TurnkeyError(
                "Missing oidcToken from OAuth exchange",
                TurnkeyErrorCodes.OAUTH_SIGNUP_ERROR,
              );
            }
            // Set the attested stamper with the oidcToken
            await client?.overrideAttestedStamper({
              oidcToken: idToken,
              publicKey,
            });
            return idToken;
          },
        });
        return;
      } catch (error) {
        throw error;
      }
    },
    [client, callbacks, masterConfig, session, user],
  );

  useEffect(() => {
    if (proxyAuthConfigRef.current) return;

    // Only fetch the proxy auth config once. Use that to build the master config.
    const fetchProxyAuthConfig = async () => {
      try {
        let proxyAuthConfig: ProxyTGetWalletKitConfigResponse | undefined;
        if (shouldFetchWalletKitConfig) {
          // Only fetch the proxy auth config if we have an authProxyId and the autoFetchWalletKitConfig param is enabled or not passed in.
          const sanitizedAuthProxyUrl =
            config.authProxyUrl && config.authProxyUrl.trim()
              ? config.authProxyUrl
              : undefined;
          proxyAuthConfig = await getAuthProxyConfig(
            config.authProxyConfigId!, // Can assert safely. See shouldFetchWalletKitConfig definition.
            sanitizedAuthProxyUrl,
          );
          proxyAuthConfigRef.current = proxyAuthConfig;
        }

        setMasterConfig(buildConfig(proxyAuthConfig));
      } catch (error) {
        setClientState(ClientState.Error);
        // Without this the failure is silent: the provider goes to Error, every
        // guarded method then throws "Config is not ready yet!", and the cause
        // never reaches the integrator.
        if (
          error instanceof TurnkeyError ||
          error instanceof TurnkeyNetworkError
        ) {
          callbacks?.onError?.(error);
        } else {
          callbacks?.onError?.(
            new TurnkeyError(
              `Failed to fetch the wallet kit configuration`,
              TurnkeyErrorCodes.INITIALIZE_CLIENT_ERROR,
              error,
            ),
          );
        }
      }
    };

    fetchProxyAuthConfig();
  }, []);

  useEffect(() => {
    // Start the client initialization process once we have the master config.
    if (!masterConfig) return;
    initializeClient();
  }, [masterConfig]);

  useEffect(() => {
    // Handle changes to the passed in config prop -- update the master config
    // Rebuild the master config with the updated config and stored proxyAuthConfig
    // If we don't have a stored proxyAuthConfig and we need to fetch it, we wait until that fetch is done in the other useEffect.
    // If shouldFetchWalletKitConfig is false, we'll never have a proxyAuthConfig to build the master config with, so this useEffect should always run.
    if (!proxyAuthConfigRef.current && shouldFetchWalletKitConfig) return;

    setMasterConfig(buildConfig(proxyAuthConfigRef.current ?? undefined));
  }, [config, proxyAuthConfigRef.current]);

  useEffect(() => {
    // authState must be consistent with session state. We found during testing that there are cases where the session and authState can be out of sync in very rare edge cases.
    // This will ensure that they are always in sync and remove the need to setAuthState manually in other places.
    if (session && isValidSession(session)) {
      setAuthState(AuthState.Authenticated);
    } else {
      setAuthState(AuthState.Unauthenticated);
    }
  }, [session]);

  useEffect(() => {
    // After client and config are ready, initialize sessions then mark client ready.
    if (!client || !masterConfig) return;

    clearSessionTimeouts();

    if (
      masterConfig.walletConfig?.features?.auth ||
      masterConfig.walletConfig?.features?.connecting
    ) {
      fetchWalletProviders();
    }

    initializeSessions().finally(() => {
      setClientState(ClientState.Ready);
    });

    // Only set the onMfaRequired handler if we have a mfaHandler set.
    const mfaHandler = mfaHandlerRef.current;
    if (mfaHandler) {
      client.httpClient.config.onMfaRequired = async (ctx) => {
        await mfaHandler(ctx);
      };
    }

    return () => {
      clearSessionTimeouts();
    };
  }, [client]);

  // WalletConnect can emit several events in quick succession, so we debounce
  // the refreshes triggered by the listener below
  const debouncedRefreshWallets = useDebouncedCallback(
    maybeRefreshWallets,
    100,
  );
  const debouncedFetchWalletProviders = useDebouncedCallback(
    fetchWalletProviders,
    100,
  );

  useEffect(() => {
    if (walletProviders.length === 0) return;

    const cleanups: Array<() => void> = [];

    // Find the WalletConnect provider from our discovered providers
    const wcProvider = walletProviders.find(
      (p) => p.interfaceType === WalletInterfaceType.WalletConnect,
    );

    if (wcProvider) {
      const standardEvents = (wcProvider.provider as any)?.features?.[
        "standard:events"
      ];
      if (standardEvents?.on) {
        const unsubscribe = standardEvents.on("change", async (evt: any) => {
          // Deep link / QR expired — refresh to get new URI
          if (evt?.type === "proposalExpired") {
            debouncedFetchWalletProviders();
            return;
          }

          if (evt?.type === "failed") {
            debouncedFetchWalletProviders();
            callbacks?.onError?.(
              new TurnkeyError(
                `WalletConnect initialization failed: ${evt.error || "Unknown error"}`,
                TurnkeyErrorCodes.WALLET_CONNECT_INITIALIZATION_ERROR,
                evt.error,
              ),
            );
            return;
          }

          if (evt?.type === "initialized") {
            // this updates our walletProvider state
            const providers = await fetchWalletProviders();

            // if we have an active session, we need to restore any possibly connected
            // WalletConnect wallets since its now initialized
            const currentSession = await getSession();
            if (currentSession) {
              const wcProviders = providers?.filter(
                (p) => p.interfaceType === WalletInterfaceType.WalletConnect,
              );

              const wcWallets = await fetchWallets({
                walletProviders: wcProviders,
                connectedOnly: true,
              });

              if (wcWallets.length > 0) {
                setWallets((prev) =>
                  mergeWalletsWithoutDuplicates(prev, wcWallets),
                );
              }
            }

            return;
          }

          // any other event (disconnect, chain switch, accounts changed)
          // logged in → refresh wallets (this also refreshes walletProviders)
          // logged out → only refresh walletProviders
          const currentSession = await getSession();
          if (currentSession) {
            debouncedRefreshWallets();
          } else {
            debouncedFetchWalletProviders();
          }
        });
        cleanups.push(unsubscribe);
      }
    }

    return () => {
      cleanups.forEach((remove) => remove());
    };
  }, [
    walletProviders,
    getSession,
    fetchWalletProviders,
    fetchWallets,
    debouncedRefreshWallets,
    debouncedFetchWalletProviders,
  ]);

  return (
    <ClientContext.Provider
      value={{
        session,
        allSessions,
        clientState,
        authState,
        user,
        wallets,
        config: masterConfig,
        httpClient: client?.httpClient,
        createHttpClient,
        overrideApiKeyStamper,
        overridePasskeyStamper,
        overrideAttestedStamper,
        createPasskey,
        logout,
        loginWithPasskey,
        signUpWithPasskey,
        initOtp,
        verifyOtp,
        exchangeOauth2Code,
        loginWithOtp,
        signUpWithOtp,
        completeOtp,
        loginWithOauth,
        signUpWithOauth,
        completeOauth,
        walletProviders,
        fetchWalletProviders,
        connectWalletAccount,
        disconnectWalletAccount,
        switchWalletAccountChain,
        buildWalletLoginRequest,
        loginWithWallet,
        signUpWithWallet,
        loginOrSignupWithWallet,
        fetchWallets,
        fetchWalletAccounts,
        fetchPrivateKeys,
        verifyAppProofs,
        refreshWallets,
        signMessage,
        signTransaction,
        signAndSendTransaction,
        ethSendTransaction,
        ethSendErc20Transfer,
        solSendTransaction,
        pollTransactionStatus,
        fetchUser,
        fetchOrCreateP256ApiKeyUser,
        fetchOrCreatePolicies,
        refreshUser,
        updateUserEmail,
        removeUserEmail,
        updateUserPhoneNumber,
        removeUserPhoneNumber,
        updateUserName,
        addOauthProvider,
        removeOauthProviders,
        addPasskey,
        removePasskeys,
        createWallet,
        createWalletAccounts,
        exportWallet,
        exportPrivateKey,
        exportWalletAccount,
        importWallet,
        importPrivateKey,
        deleteSubOrganization,
        storeSession,
        clearSession,
        clearAllSessions,
        refreshSession,
        getSession,
        getAllSessions,
        setActiveSession,
        clearUnusedKeyPairs,
        getActiveSessionKey,
        createApiKeyPair,
        deleteApiKeyPair,
        signWithApiKey,
        getProxyAuthConfig,
        handleGoogleOauth,
        handleXOauth,
        handleDiscordOauth,
        handleAppleOauth,
        handleAppleWebOauth,
        handleFacebookOauth,
        fetchBootProofForAppProof,
        setMfaHandler,
      }}
    >
      {children}
    </ClientContext.Provider>
  );
};
