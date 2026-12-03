import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  consumeChatReportRateLimit,
  createChatReport,
  getAuthenticatedAccount,
  listChatMessages,
} = vi.hoisted(() => ({
  consumeChatReportRateLimit: vi.fn(),
  createChatReport: vi.fn(),
  getAuthenticatedAccount: vi.fn(),
  listChatMessages: vi.fn(),
}));

vi.mock("../src/lib/authenticated-account", () => ({ getAuthenticatedAccount }));
vi.mock("../src/lib/chat/moderation", () => ({
  CHAT_REPORT_REASONS: ["harassment", "spam", "personal_information", "other"],
  createChatReport,
}));
vi.mock("../src/lib/chat/store", () => ({ listChatMessages }));
vi.mock("../src/lib/chat/report-rate-limit", () => ({ consumeChatReportRateLimit }));
vi.mock("../src/lib/api-telemetry", () => ({
  withApiTelemetry: (_route: string, _method: string, handler: (...args: never[]) => Promise<Response>) => handler,
}));

import { POST } from "../src/app/api/chat/[room]/reports/route";

const reporter = { accountId: "reporter_1", userName: "Reporter", role: "user" as const, user: { id: "auth-id" } };
const message = {
  seq: 4,
  room: "global" as const,
  accountId: "author_1",
  userName: "Author",
  text: "reported text",
  createdAt: 1234,
};

function post(payload: unknown, authenticated = true) {
  return POST(new Request("https://notes.example/api/chat/global/reports", {
    method: "POST",
    headers: authenticated ? { authorization: "Bearer token" } : {},
    body: JSON.stringify(payload),
  }), { params: Promise.resolve({ room: "global" }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  getAuthenticatedAccount.mockResolvedValue(reporter);
  consumeChatReportRateLimit.mockResolvedValue({ allowed: true });
  listChatMessages.mockResolvedValue([message]);
});

describe("POST /api/chat/[room]/reports", () => {
  it("requires sign-in and validates report fields", async () => {
    expect((await post({ messageSeq: 4, reason: "spam" }, false)).status).toBe(401);
    expect((await post({ messageSeq: 4, reason: "unknown" })).status).toBe(400);
    expect((await post({ messageSeq: 0, reason: "spam" })).status).toBe(400);
    expect(createChatReport).not.toHaveBeenCalled();
  });

  it("stores a report snapshot for an available message", async () => {
    const response = await post({ messageSeq: 4, reason: "spam", details: " repeated links " });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(createChatReport).toHaveBeenCalledWith({
      room: "global",
      message,
      reporterAccountId: "reporter_1",
      reason: "spam",
      details: "repeated links",
    });
  });

  it("rejects self-reports, removed messages, duplicates, and rate-limited reporters", async () => {
    listChatMessages.mockResolvedValueOnce([{ ...message, accountId: reporter.accountId }]);
    expect((await post({ messageSeq: 4, reason: "spam" })).status).toBe(400);

    listChatMessages.mockResolvedValueOnce([{ ...message, moderated: true }]);
    expect((await post({ messageSeq: 4, reason: "spam" })).status).toBe(409);

    createChatReport.mockRejectedValueOnce(new Error("duplicate_report"));
    expect((await post({ messageSeq: 4, reason: "spam" })).status).toBe(409);

    consumeChatReportRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 30 });
    expect((await post({ messageSeq: 4, reason: "spam" })).status).toBe(429);
  });
});
