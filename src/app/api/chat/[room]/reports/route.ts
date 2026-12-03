import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getAuthenticatedAccount } from "@/lib/authenticated-account";
import { isChatRoom } from "@/lib/chat/messages";
import {
  CHAT_REPORT_REASONS,
  createChatReport,
} from "@/lib/chat/moderation";
import { listChatMessages } from "@/lib/chat/store";
import { consumeChatReportRateLimit } from "@/lib/chat/report-rate-limit";
import { withApiTelemetry } from "@/lib/api-telemetry";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ room: string }>;
}

function jsonError(message: string, status: number, headers?: HeadersInit) {
  return NextResponse.json(
    { error: message },
    { status, headers: { "Cache-Control": "no-store", ...headers } },
  );
}

async function postReport(request: Request, context: RouteContext) {
  const { room } = await context.params;
  if (!isChatRoom(room)) return jsonError("Chat room not found.", 404);

  const authorization = request.headers.get("authorization");
  if (!authorization) return jsonError("Sign in to report a message.", 401);

  let account;
  try {
    account = await getAuthenticatedAccount(request);
  } catch (error) {
    console.error("Chat report account verification failed", error);
    return jsonError("Unable to verify your account.", 503);
  }
  if (!account) return jsonError("Sign in to report a message.", 401);

  const rawBody = await request.text();
  if (rawBody.length > 2_000) return jsonError("Request body is too large.", 413);
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return jsonError("A valid report is required.", 400);
  }

  const record = payload as Record<string, unknown>;
  const seq = record.messageSeq;
  const reason = record.reason;
  const details = typeof record.details === "string" ? record.details.trim() : "";
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1
      || typeof reason !== "string"
      || !(CHAT_REPORT_REASONS as readonly string[]).includes(reason)
      || details.length > 500) {
    return jsonError("The report details are invalid.", 400);
  }

  const accountHash = createHash("sha256").update(account.accountId).digest("hex");
  try {
    const limit = await consumeChatReportRateLimit(accountHash);
    if (!limit.allowed) {
      return jsonError("You’ve submitted too many reports. Try again later.", 429, {
        "Retry-After": String(limit.retryAfterSeconds),
      });
    }

    const [message] = await listChatMessages(room, seq - 1, 1);
    if (!message || message.seq !== seq) return jsonError("That message is no longer available.", 404);
    if (message.moderated) return jsonError("That message has already been removed.", 409);
    if (message.accountId === account.accountId) return jsonError("You cannot report your own message.", 400);

    await createChatReport({
      room,
      message,
      reporterAccountId: account.accountId,
      reason: reason as (typeof CHAT_REPORT_REASONS)[number],
      details: details || null,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "duplicate_report") {
      return jsonError("You have already reported that message.", 409);
    }
    console.error("Chat report could not be processed", error);
    return jsonError("Unable to submit your report right now.", 503);
  }

  return NextResponse.json({ submitted: true }, {
    status: 201,
    headers: { "Cache-Control": "no-store" },
  });
}

export const POST = withApiTelemetry("/api/chat/:room/reports", "POST", postReport);
