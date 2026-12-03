import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  getAuthenticatedAccount,
  consumeApiKeyManagementRateLimit,
  createSupabaseAdminClient,
  from,
} = vi.hoisted(() => ({
  getAuthenticatedAccount: vi.fn(),
  consumeApiKeyManagementRateLimit: vi.fn(),
  createSupabaseAdminClient: vi.fn(),
  from: vi.fn(),
}));

vi.mock("@/lib/authenticated-account", () => ({ getAuthenticatedAccount }));
vi.mock("@/lib/api-rate-limit", () => ({ consumeApiKeyManagementRateLimit }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient }));
vi.mock("@/lib/api-key", () => ({
  generateApiKey: vi.fn(() => "nbv2_secret"),
  hashApiKey: vi.fn(() => "hashed"),
  isValidApiKeyId: vi.fn(() => true),
}));
vi.mock("@/lib/api-telemetry", () => ({
  withApiTelemetry: <T extends (...args: never[]) => unknown>(
    _path: string,
    _method: string,
    handler: T,
  ): T => handler,
}));

import { GET, POST } from "../src/app/api/v1/keys/route";
import { DELETE } from "../src/app/api/v1/keys/[id]/route";

const account = {
  accountId: "test-user",
  user: { id: "auth-user-id" },
};

function request(method = "GET", body?: unknown) {
  return new Request("https://example.test/api/v1/keys", {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("API key management rate limits", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAuthenticatedAccount.mockResolvedValue(account);
    consumeApiKeyManagementRateLimit.mockResolvedValue({
      allowed: false,
      limit: 10,
      remaining: 0,
      retryAfterSeconds: 30,
    });
    from.mockReturnValue({});
    createSupabaseAdminClient.mockReturnValue({ from });
  });

  it("limits key listing, creation, and revocation by account", async () => {
    const listResponse = await GET(request());
    const createResponse = await POST(request("POST", { name: "test" }));
    const deleteResponse = await DELETE(request("DELETE"), { params: Promise.resolve({ id: "key-id" }) });

    expect([listResponse.status, createResponse.status, deleteResponse.status]).toEqual([429, 429, 429]);
    expect(listResponse.headers.get("retry-after")).toBe("30");
    expect(consumeApiKeyManagementRateLimit.mock.calls).toEqual([
      ["test-user", "list"],
      ["test-user", "create"],
      ["test-user", "revoke"],
    ]);
    expect(from).not.toHaveBeenCalled();
  });

  it("fails closed when the management limiter is unavailable", async () => {
    consumeApiKeyManagementRateLimit.mockRejectedValue(new Error("Redis unavailable"));

    const response = await POST(request("POST", { name: "test" }));

    expect(response.status).toBe(503);
    expect(from).not.toHaveBeenCalled();
  });
});
