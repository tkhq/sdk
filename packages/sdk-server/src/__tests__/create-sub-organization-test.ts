import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";

import { readFixture } from "../__fixtures__/shared";
import { Turnkey } from "../index";

const SUB_ORG_ID = "sub-org-id";
const ROOT_USER_IDS = ["root-user-id"];

// Like the API, answers each activity version with that version's result.
const RESULT_KEY_BY_ACTIVITY_TYPE: Record<string, string> = {
  ACTIVITY_TYPE_CREATE_SUB_ORGANIZATION_V8: "createSubOrganizationResultV8",
  ACTIVITY_TYPE_CREATE_SUB_ORGANIZATION_V9: "createSubOrganizationResultV9",
};

beforeEach(() => {
  jest
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (_url, init?: RequestInit) => {
      const { type } = JSON.parse(String(init?.body));
      const activity = {
        id: "activity-id",
        organizationId: "parent-org-id",
        fingerprint: "fingerprint",
        type,
        status: "ACTIVITY_STATUS_COMPLETED",
        result: {
          [RESULT_KEY_BY_ACTIVITY_TYPE[type]!]: {
            subOrganizationId: SUB_ORG_ID,
            rootUserIds: ROOT_USER_IDS,
          },
        },
      };
      return new Response(JSON.stringify({ activity }), { status: 200 });
    });
});

afterEach(() => {
  jest.restoreAllMocks();
});

test("createSubOrganization returns the new sub-organization's ID and root user IDs", async () => {
  const { privateKey, publicKey } = await readFixture();
  const client = new Turnkey({
    apiBaseUrl: "https://mocked.turnkey.com",
    apiPrivateKey: privateKey,
    apiPublicKey: publicKey,
    defaultOrganizationId: "parent-org-id",
  }).apiClient();

  const result = await client.createSubOrganization({
    subOrganizationName: "sub-org",
    rootUsers: [],
    rootQuorumThreshold: 1,
  });

  expect(result.subOrganizationId).toBe(SUB_ORG_ID);
  expect(result.rootUserIds).toEqual(ROOT_USER_IDS);
});
