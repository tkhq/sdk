import { afterEach, describe, expect, it, jest } from "@jest/globals";

import { TurnkeySDKClientBase } from "../__generated__/sdk-client-base";
import { StamperType } from "../__types__";

const SUB_ORG_ID = "sub-org-id";
const ROOT_USER_IDS = ["root-user-id"];

// Like the API, answers each activity version with that version's result.
const RESULT_KEY_BY_ACTIVITY_TYPE: Record<string, string> = {
  ACTIVITY_TYPE_CREATE_SUB_ORGANIZATION_V8: "createSubOrganizationResultV8",
  ACTIVITY_TYPE_CREATE_SUB_ORGANIZATION_V9: "createSubOrganizationResultV9",
};

function stubFetch() {
  global.fetch = jest.fn(
    async (_url: string | URL | Request, init?: RequestInit) => {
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
    },
  ) as typeof fetch;
}

describe("createSubOrganization", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("returns the new sub-organization's ID and root user IDs", async () => {
    stubFetch();
    const client = new TurnkeySDKClientBase({
      apiBaseUrl: "https://api.example.com",
      organizationId: "parent-org-id",
      apiKeyStamper: {
        stamp: async () => ({
          stampHeaderName: "X-Stamp",
          stampHeaderValue: "stamp",
        }),
      },
      defaultStamperType: StamperType.ApiKey,
    });

    const result = await client.createSubOrganization({
      subOrganizationName: "sub-org",
      rootUsers: [],
      rootQuorumThreshold: 1,
    });

    expect(result.subOrganizationId).toBe(SUB_ORG_ID);
    expect(result.rootUserIds).toEqual(ROOT_USER_IDS);
  });
});
