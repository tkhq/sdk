import { expect, test } from "@jest/globals";
import { ApiKeyCurve, Turnkey, type ApiKeyAlgorithm } from "../index";

const keys = { apiPublicKey: "public", apiPrivateKey: "private" };

const sdk = (stamperAlgorithm?: ApiKeyAlgorithm) =>
  new Turnkey({
    ...keys,
    apiBaseUrl: "https://api.turnkey.com",
    defaultOrganizationId: "org-id",
    stamperAlgorithm,
  });

const algorithmOf = (turnkey: Turnkey) => (turnkey as any).stamper.algorithm;

test("defaults to P-256", () => {
  const turnkey = sdk();
  turnkey.apiClient();
  expect(algorithmOf(turnkey)).toBe(ApiKeyCurve.API_KEY_CURVE_P256);
});

test("uses the config's algorithm", () => {
  const turnkey = sdk(ApiKeyCurve.API_KEY_CURVE_ML_DSA_44);
  turnkey.apiClient();
  expect(algorithmOf(turnkey)).toBe(ApiKeyCurve.API_KEY_CURVE_ML_DSA_44);
});

test("credentials passed to apiClient use their own algorithm", () => {
  const turnkey = sdk(ApiKeyCurve.API_KEY_CURVE_ML_DSA_44);
  turnkey.apiClient(keys);
  expect(algorithmOf(turnkey)).toBe(ApiKeyCurve.API_KEY_CURVE_P256);

  turnkey.apiClient({
    ...keys,
    stamperAlgorithm: ApiKeyCurve.API_KEY_CURVE_ML_DSA_44,
  });
  expect(algorithmOf(turnkey)).toBe(ApiKeyCurve.API_KEY_CURVE_ML_DSA_44);
});
