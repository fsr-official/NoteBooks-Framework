import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  getAuthenticatedAccount,
  consumeAccountDataRateLimit,
  listChatMessages,
  anonymizeChatMessagesForAccount,
  createSupabaseAdminClient,
  deleteUser,
  from,
} = vi.hoisted(() => ({
  getAuthenticatedAccount: vi.fn(),
  consumeAccountDataRateLimit: vi.fn(),
  listChatMessages: vi.fn(),
  anonymizeChatMessagesForAccount: vi.fn(),
  createSupabaseAdminClient: vi.fn(),
  deleteUser: vi.fn(),
  from: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/authenticated-account", () => ({ getAuthenticatedAccount }));
vi.mock("@/lib/account-data-rate-limit", () => ({ consumeAccountDataRateLimit }));
vi.mock("@/lib/chat/store", () => ({ listChatMessages, anonymizeChatMessagesForAccount }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient }));
vi.mock("@/lib/api-telemetry", () => ({
  withApiTelemetry: <T extends (...args: never[]) => unknown>(
    _path: string,
    _method: string,
    handler: T,
  ): T => handler,
}));

import { DELETE, GET } from "../src/app/api/account/data/route";

const userAccount = {
  accountId: "test-user",
  userName: "Test User",
  role: "user" as const,
  user: {
    id: "auth-user-id",
    email: "user@example.test",
    last_sign_in_at: new Date().toISOString(),
  },
};

function configureQueries() {
  from.mockImplementation((table: string) => {
    const data = table === "accounts"
      ? { account_id: "test-user", user_name: "Test User", role: "user" }
      : [];
    const query: Record<string, unknown> = {
      select: () => query,
      eq: () => query,
      order: () => query,
      range: () => query,
      update: () => query,
      maybeSingle: async () => ({ data, error: null }),
      then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
        Promise.resolve({ data, error: null }).then(resolve, reject),
    };
    return query;
  });
  createSupabaseAdminClient.mockReturnValue({
    from,
    auth: { admin: { deleteUser } },
  });
}

function request(method = "GET", body?: unknown, authTime = Math.floor(Date.now() / 1000)) {
  return new Request("https://example.test/api/account/data", {
    method,
    headers: {
      authorization: `Bearer e30.${Buffer.from(JSON.stringify({ auth_time: authTime })).toString("base64url")}.sig`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("/api/account/data", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAuthenticatedAccount.mockResolvedValue(userAccount);
    consumeAccountDataRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 1 });
    listChatMessages.mockResolvedValue([
      {
        seq: 1,
        room: "global",
        accountId: "test-user",
        userName: "Test User",
        text: "hello",
        createdAt: 1,
      },
    ]);
    anonymizeChatMessagesForAccount.mockResolvedValue(1);
    deleteUser.mockResolvedValue({ error: null });
    configureQueries();
  });

  it("exports the caller's community messages without internal account identifiers", async () => {
    const response = await GET(request());
    const exported = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toContain("notebooks-account-export-");
    expect(exported.communityMessages).toEqual([
      { seq: 1, room: "global", userName: "Test User", text: "hello", createdAt: 1 },
    ]);
    expect(JSON.stringify(exported)).not.toContain('"accountId"');
  });

  it("refuses account deletion for an administrator", async () => {
    getAuthenticatedAccount.mockResolvedValue({ ...userAccount, role: "admin" });

    const response = await DELETE(request("DELETE", { confirmation: "DELETE" }));

    expect(response.status).toBe(409);
    expect(deleteUser).not.toHaveBeenCalled();
    expect(anonymizeChatMessagesForAccount).not.toHaveBeenCalled();
  });

  it("requires explicit confirmation and recent sign-in before deleting", async () => {
    const missingConfirmation = await DELETE(request("DELETE", { confirmation: "delete" }));
    expect(missingConfirmation.status).toBe(400);

    getAuthenticatedAccount.mockResolvedValue({
      ...userAccount,
      user: { ...userAccount.user, last_sign_in_at: "2020-01-01T00:00:00.000Z" },
    });
    const staleSignIn = await DELETE(request("DELETE", { confirmation: "DELETE" }, 0));
    expect(staleSignIn.status).toBe(428);
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("anonymizes community data before deleting the auth account", async () => {
    const response = await DELETE(request("DELETE", { confirmation: "DELETE" }));

    expect(response.status).toBe(200);
    expect(anonymizeChatMessagesForAccount).toHaveBeenCalledWith("test-user");
    expect(deleteUser).toHaveBeenCalledWith("auth-user-id");
  });
});
