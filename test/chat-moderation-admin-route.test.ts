import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  applyChatModerationAction,
  getChatReportForModeration,
  listChatModerationQueue,
  redactChatMessage,
  requireAdmin,
  revokeChatSanction,
} = vi.hoisted(() => ({
  applyChatModerationAction: vi.fn(),
  getChatReportForModeration: vi.fn(),
  listChatModerationQueue: vi.fn(),
  redactChatMessage: vi.fn(),
  requireAdmin: vi.fn(),
  revokeChatSanction: vi.fn(),
}));

vi.mock("../src/lib/admin-access", () => ({ requireAdmin }));
vi.mock("../src/lib/chat/moderation", () => ({
  applyChatModerationAction,
  getChatReportForModeration,
  listChatModerationQueue,
  revokeChatSanction,
}));
vi.mock("../src/lib/chat/store", () => ({ redactChatMessage }));
vi.mock("../src/lib/api-telemetry", () => ({
  withApiTelemetry: (_route: string, _method: string, handler: (...args: never[]) => Promise<Response>) => handler,
}));

import { GET, PATCH } from "../src/app/api/admin/chat-moderation/route";

const admin = { accountId: "administrator", userName: "Admin", role: "admin" as const, user: { id: "auth-id" } };
const reportId = "123e4567-e89b-42d3-a456-426614174000";
const sanctionId = "123e4567-e89b-42d3-a456-426614174001";

function patch(payload: unknown) {
  return PATCH(new Request("https://notes.example/api/admin/chat-moderation", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdmin.mockResolvedValue({ account: admin, response: null });
  listChatModerationQueue.mockResolvedValue({ reports: [], sanctions: [] });
  getChatReportForModeration.mockResolvedValue({ room: "global", message_seq: 4 });
  redactChatMessage.mockResolvedValue(true);
});

describe("/api/admin/chat-moderation", () => {
  it("requires administrator access and returns an uncached queue", async () => {
    requireAdmin.mockResolvedValueOnce({ account: null, response: new Response(null, { status: 403 }) });
    expect((await GET(new Request("https://notes.example/api/admin/chat-moderation"))).status).toBe(403);

    const response = await GET(new Request("https://notes.example/api/admin/chat-moderation"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("validates actions and records moderator identity for accepted actions", async () => {
    expect((await patch({ reportId: "bad", action: "ban" })).status).toBe(400);
    const response = await patch({ reportId, action: "ban", reason: "rules violation" });
    expect(response.status).toBe(200);
    expect(applyChatModerationAction).toHaveBeenCalledWith({
      reportId,
      moderatorAccountId: admin.accountId,
      action: "ban",
      reason: "rules violation",
    });
  });

  it("redacts a live message before recording a hide action and supports revocation", async () => {
    expect((await patch({ reportId, action: "hide" })).status).toBe(200);
    expect(redactChatMessage).toHaveBeenCalledWith("global", 4);
    expect(applyChatModerationAction).toHaveBeenCalledWith(expect.objectContaining({ action: "hide" }));

    expect((await patch({ action: "revoke", sanctionId })).status).toBe(200);
    expect(revokeChatSanction).toHaveBeenCalledWith({
      sanctionId,
      moderatorAccountId: admin.accountId,
    });
  });
});
