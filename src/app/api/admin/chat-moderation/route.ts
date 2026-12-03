import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-access";
import {
  applyChatModerationAction,
  getChatReportForModeration,
  listChatModerationQueue,
  revokeChatSanction,
  type ChatModerationAction,
} from "@/lib/chat/moderation";
import { redactChatMessage } from "@/lib/chat/store";
import { withApiTelemetry } from "@/lib/api-telemetry";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIONS = ["dismiss", "hide", "mute", "ban"] as const;

async function getQueue(request: Request) {
  const { response } = await requireAdmin(request);
  if (response) return response;

  try {
    const queue = await listChatModerationQueue();
    return NextResponse.json(queue, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Chat moderation queue could not be loaded", error);
    return NextResponse.json({ error: "Unable to load chat moderation data." }, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}

async function updateModeration(request: Request) {
  const { account, response } = await requireAdmin(request);
  if (response) return response;
  if (!account) {
    return NextResponse.json({ error: "Administrator access is required." }, { status: 403 });
  }

  const rawBody = await request.text();
  if (rawBody.length > 2_000) {
    return NextResponse.json({ error: "Request body is too large." }, { status: 413 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return NextResponse.json({ error: "A moderation action is required." }, { status: 400 });
  }

  const record = payload as Record<string, unknown>;
  try {
    if (record.action === "revoke") {
      if (typeof record.sanctionId !== "string" || !UUID.test(record.sanctionId)) {
        return NextResponse.json({ error: "A valid sanction ID is required." }, { status: 400 });
      }
      await revokeChatSanction({
        sanctionId: record.sanctionId,
        moderatorAccountId: account.accountId,
      });
      return NextResponse.json({ updated: true }, { headers: { "Cache-Control": "no-store" } });
    }

    if (typeof record.reportId !== "string" || !UUID.test(record.reportId)
        || typeof record.action !== "string"
        || !(ACTIONS as readonly string[]).includes(record.action)) {
      return NextResponse.json({ error: "The moderation action is invalid." }, { status: 400 });
    }
    const reason = typeof record.reason === "string" ? record.reason.trim() : "";
    if (reason.length > 500) {
      return NextResponse.json({ error: "The moderation reason is too long." }, { status: 400 });
    }

    const action = record.action as ChatModerationAction;
    if (action === "hide") {
      const report = await getChatReportForModeration(record.reportId);
      if (!report) return NextResponse.json({ error: "Open report not found." }, { status: 404 });
      const redacted = await redactChatMessage(report.room, report.message_seq);
      if (!redacted) {
        return NextResponse.json({ error: "The reported message is no longer in the live chat." }, { status: 409 });
      }
    }

    await applyChatModerationAction({
      reportId: record.reportId,
      moderatorAccountId: account.accountId,
      action,
      reason: reason || null,
    });
    return NextResponse.json({ updated: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Chat moderation action failed", error);
    return NextResponse.json({ error: "Unable to apply that moderation action." }, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}

export const GET = withApiTelemetry("/api/admin/chat-moderation", "GET", getQueue);
export const PATCH = withApiTelemetry("/api/admin/chat-moderation", "PATCH", updateModeration);
