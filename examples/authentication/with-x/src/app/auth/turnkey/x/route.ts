import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import {
  DEFAULT_SOLANA_ACCOUNTS,
  Turnkey as TurnkeySDKClient,
} from "@turnkey/sdk-server";
import { encryptOauth2ToBundle, generateP256KeyPair } from "@turnkey/crypto";
// import { decryptCredentialBundle } from "@turnkey/crypto"; // needed if you want to decrypt the bearer token (see commented-out code starting at line 86)
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";

export async function POST(req: Request) {
  const body = await req.json();
  if (!body?.auth_code) {
    return NextResponse.json({ error: "Missing auth_code" }, { status: 400 });
  }

  if (!body?.state) {
    return NextResponse.json({ error: "Missing state" }, { status: 400 });
  }

  if (!body?.public_key) {
    return NextResponse.json({ error: "Missing public_key" }, { status: 400 });
  }

  // ensure the X_CLIENT_ID environment variable has been set
  if (!process.env.X_CLIENT_ID) {
    return NextResponse.json(
      {
        error:
          "Missing X_CLIENT_ID environment variable, please set it in .env.local",
      },
      { status: 400 },
    );
  }

  // ensure the X_REDIRECT_URI environment variable has been set
  if (!process.env.X_REDIRECT_URI) {
    return NextResponse.json(
      {
        error:
          "Missing X_REDIRECT_URI environment variable, please set it in .env.local",
      },
      { status: 400 },
    );
  }

  const cookieStore = await cookies();
  const codeVerifier = cookieStore.get("pkce_verifier")?.value;
  const expectedState = cookieStore.get("pkce_state")?.value;
  if (!codeVerifier || !expectedState) {
    return NextResponse.json(
      { error: "Missing PKCE verifier" },
      { status: 400 },
    );
  }
  if (body.state !== expectedState) {
    return NextResponse.json({ error: "Invalid state" }, { status: 400 });
  }
  const sessionPublicKey = body.public_key;

  try {
    // construct a TurnkeyClient with the parent organization api key saved in .env.local
    // this is a server component and is never exposed to the client
    const turnkeyClient = new TurnkeySDKClient({
      apiBaseUrl: process.env.NEXT_PUBLIC_BASE_URL!,
      apiPublicKey: process.env.API_PUBLIC_KEY!,
      apiPrivateKey: process.env.API_PRIVATE_KEY!,
      defaultOrganizationId: process.env.NEXT_PUBLIC_ORGANIZATION_ID!,
    });

    // exchange the auth code for an OIDC token issued by Turnkey, to be used with a future LoginWithOAuth or CreateSubOrganization activity
    // the auth code, PKCE verifier, redirect URI, and nonce are encrypted to Turnkey's TLS Fetcher enclave before they are sent
    // NOTE: P256 keypair is only required if you would like the encrypted bearer token to be returned in the response
    const keypair = generateP256KeyPair();

    const oauth2CredentialId = process.env.OAUTH2_CREDENTIAL_ID!;
    const { enclaveTargetMessage } = await turnkeyClient
      .apiClient()
      .initOauth2Authenticate({
        oauth2CredentialId,
        encryptionSuite: "TRANSPORT_ENCRYPTION_SUITE_ENCLAVE_ENCRYPT_V2",
      });
    const { encryptedMessage, targetPublicKey } = await encryptOauth2ToBundle({
      bundle: {
        organizationId: process.env.NEXT_PUBLIC_ORGANIZATION_ID!,
        oauth2CredentialId,
        provider: "OAUTH2_PROVIDER_X",
        clientId: process.env.X_CLIENT_ID!,
        authCode: body.auth_code,
        redirectUri: process.env.X_REDIRECT_URI!,
        codeVerifier,
        bearerTokenTargetPublicKey: keypair.publicKeyUncompressed,
        nonce: bytesToHex(sha256(sessionPublicKey)),
      },
      enclaveTargetMessage,
    });
    const { oidcToken } = await turnkeyClient.apiClient().oauth2Authenticate({
      oauth2CredentialId,
      encryptedMessage,
      targetPublicKey,
    });

    // you can now decrypt and store the bearer token as shown below (code commented out for security reasons)
    // const encryptedBearerToken = getEncryptedBearerTokenFromOidcToken(oidcToken);
    // if (encryptedBearerToken !== undefined) {
    //   const decryptedBearerToken = await decryptCredentialBundle(
    //     encryptedBearerToken,
    //     keypair.privateKey,
    //   );
    // }

    // check if there are any existing users with that OIDC token
    const getSubOrgIdsResponse = await turnkeyClient.apiClient().getSubOrgIds({
      organizationId: process.env.NEXT_PUBLIC_ORGANIZATION_ID!,
      filterType: "OIDC_TOKEN",
      filterValue: oidcToken,
    });

    let subOrgId: string;

    if (getSubOrgIdsResponse.organizationIds.length == 0) {
      // if no user was found with that OIDC Token create a new sub-organization
      const subOrgName = "X sub-organization " + Date.now();
      const createSubOrgResponse = await turnkeyClient
        .apiClient()
        .createSubOrganization({
          subOrganizationName: subOrgName,
          rootQuorumThreshold: 1,
          rootUsers: [
            {
              userName: subOrgName,
              apiKeys: [],
              authenticators: [],
              oauthProviders: [
                {
                  providerName: "X",
                  oidcToken,
                },
              ],
            },
          ],
          wallet: {
            walletName: subOrgName + " wallet",
            accounts: [...DEFAULT_SOLANA_ACCOUNTS],
          },
        });

      subOrgId =
        createSubOrgResponse.activity.result.createSubOrganizationResultV8!
          .subOrganizationId;
    } else if (getSubOrgIdsResponse.organizationIds.length > 1) {
      // multiple sub orgs with the same OIDC token, shouldn't be possible
      return NextResponse.json(
        { error: `Error performing OAuth 2.0 authentication` },
        { status: 400 },
      );
    } else {
      subOrgId = getSubOrgIdsResponse.organizationIds[0]!;
    }

    // a user was found with that OIDC token, try logging them in
    const loginWithOAuthResponse = await turnkeyClient.apiClient().oauthLogin({
      organizationId: subOrgId,
      oidcToken,
      publicKey: sessionPublicKey,
    });

    const response = NextResponse.json({
      ok: true,
      session: loginWithOAuthResponse.session,
    });
    response.cookies.delete("pkce_verifier");
    response.cookies.delete("pkce_state");
    return response;
  } catch (e) {
    return NextResponse.json(
      { error: `Error performing OAuth 2.0 authentication: ${e}` },
      { status: 400 },
    );
  }
}

// // Gets the encrypted bearer token from the b64-encoded OIDC ID Token
// function getEncryptedBearerTokenFromOidcToken(
//   token: string,
// ): string | undefined {
//   const payloadSeg = token.split(".")[1];
//   if (!payloadSeg) throw new Error("Invalid JWT");

//   // base64url -> base64 (and pad)
//   const b64 = payloadSeg.replace(/-/g, "+").replace(/_/g, "/");
//   const padded = b64 + "===".slice((b64.length + 3) % 4);

//   const json = Buffer.from(padded, "base64").toString("utf8");
//   const claims = JSON.parse(json) as Record<string, unknown>;

//   // Your example token actually has "encrypted_bearer_token".
//   return claims["encrypted_bearer_token"] as string | undefined;
// }
