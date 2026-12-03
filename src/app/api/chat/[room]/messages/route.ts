import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { NextResponse } from "next/server";
import { getAuthenticatedAccount } from "@/lib/authenticated-account";
import {
  isChatRoom,
  parseChatCursor,
  toPublicMessage,
  validateChatText,
} from "@/lib/chat/messages";
import { consumeChatRateLimit } from "@/lib/chat/rate-limit";
import {
  acquireChatCooldown,
  listChatMessages,
  listChatModerationUpdates,
  postChatMessage,
} from "@/lib/chat/store";
import { mirrorChatMessageToDiscord } from "@/lib/chat/discord";
import { getActiveChatSanction } from "@/lib/chat/moderation";
import { isTurnstileVerificationValid } from "@/lib/turnstile-policy";
import { verifyTurnstileToken } from "@/lib/turnstile-verification";
import { withApiTelemetry } from "@/lib/api-telemetry";

export const dynamic = "force-dynamic";

const MAX_BODY_LENGTH = 4_000;

interface RouteContext {
  params: Promise<{ room: string }>;
}

function jsonError(message: string, status: number, headers?: HeadersInit) {
  return NextResponse.json(
    { error: message },
    { status, headers: { "Cache-Control": "no-store", ...headers } },
  );
}

function hashIdentifier(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function requestIp(request: Request): string | null {
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp && isIP(realIp) !== 0) return realIp;
  const forwardedIps = request.headers.get("x-forwarded-for")
    ?.split(",")
    .map((value) => value.trim())
    .filter((value) => isIP(value) !== 0);
  return forwardedIps?.[forwardedIps.length - 1] ?? null;
}

async function getMessages(request: Request, context: RouteContext) {
  const { room } = await context.params;
  if (!isChatRoom(room)) return jsonError("Chat room not found.", 404);

  const searchParams = new URL(request.url).searchParams;
  const cursor = parseChatCursor(searchParams.get("after"));
  if (!cursor.ok) return jsonError("The after cursor must be a non-negative integer.", 400);
  const moderationAfter = parseChatCursor(searchParams.get("moderationAfter"));
  if (!moderationAfter.ok) return jsonError("The moderation cursor must be a non-negative integer.", 400);

  let messages;
  let moderationUpdates;
  try {
    [messages, moderationUpdates] = await Promise.all([
      listChatMessages(room, cursor.after),
      listChatModerationUpdates(room, moderationAfter.after ?? 0),
    ]);
  } catch (error) {
    console.error("Chat messages could not be read", error);
    return jsonError("Chat is temporarily unavailable.", 503);
  }

  // Public data, identical for everyone with the same cursor: let the CDN
  // collapse many pollers into ~1 Redis read per few seconds.
  return NextResponse.json(
    {
      messages: messages.map(toPublicMessage),
      moderationUpdates: moderationUpdates.messages.map(toPublicMessage),
      moderationCursor: moderationUpdates.cursor,
    },
    { headers: { "Cache-Control": "public, max-age=0, s-maxage=3" } },
  );
}

async function postMessage(request: Request, context: RouteContext) {
  const { room } = await context.params;
  if (!isChatRoom(room)) return jsonError("Chat room not found.", 404);

  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_LENGTH) return jsonError("Request body is too large.", 413);
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }
  const text = validateChatText(
    payload && typeof payload === "object" ? (payload as Record<string, unknown>).text : undefined,
  );
  if (!text.ok) return jsonError(text.error, 400);

  const record = payload && typeof payload === "object"
    ? payload as Record<string, unknown>
    : {};

  // Signed-in identity comes only from the verified session, never the body.
  let account;
  try {
    account = await getAuthenticatedAccount(request);
  } catch (error) {
    console.error("Chat account verification failed", error);
    return jsonError("Unable to verify your account.", 503);
  }
  let moderationId: string;
  let userName: string;
  if (account) {
    moderationId = account.accountId;
    userName = account.userName;
  } else {
    const turnstileToken = typeof record.turnstileToken === "string"
      ? record.turnstileToken
      : "";
    const visitorId = typeof record.visitorId === "string"
      ? record.visitorId
      : "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(visitorId)) {
      return jsonError("A browser identity is required for anonymous chat.", 400);
    }
    if (!turnstileToken) {
      return jsonError("Complete the security verification before posting.", 403);
    }
    const ip = requestIp(request);
    if (!ip && process.env.NODE_ENV === "production") {
      console.error("Chat rate limiter cannot determine the request IP");
      return jsonError("Chat protection is temporarily unavailable.", 503);
    }
    try {
      const ipLimit = await consumeChatRateLimit(
        hashIdentifier(ip ?? "local-development"),
        "anonymous-ip",
      );
      if (!ipLimit.allowed) {
        return jsonError("This network has reached the chat message limit.", 429, {
          "Retry-After": String(ipLimit.retryAfterSeconds),
        });
      }
      const browserLimit = await consumeChatRateLimit(hashIdentifier(visitorId), "anonymous-browser");
      if (!browserLimit.allowed) {
        return jsonError("This browser has reached the chat message limit.", 429, {
          "Retry-After": String(browserLimit.retryAfterSeconds),
        });
      }
    } catch (error) {
      console.error("Chat protection unavailable", error);
      return jsonError("Chat protection is temporarily unavailable.", 503);
    }

    let captchaResult;
    try {
      captchaResult = await verifyTurnstileToken(turnstileToken);
    } catch (error) {
      console.error("Chat Turnstile verification failed", error);
      return jsonError("Security verification is temporarily unavailable.", 503);
    }
    const url = new URL(request.url);
    if (!isTurnstileVerificationValid(captchaResult, "chat-send", url.hostname)) {
      return jsonError("The security verification is invalid or expired.", 403);
    }
    moderationId = `anon:${hashIdentifier(ip ?? "local-development")}:${hashIdentifier(visitorId)}`;
    userName = "Guest";
  }

  try {
    const sanction = await getActiveChatSanction(moderationId);
    if (sanction) {
      return jsonError("You cannot post in chat right now.", 403);
    }
  } catch (error) {
    console.error("Chat moderation status could not be checked", error);
    return jsonError("Chat protection is temporarily unavailable.", 503);
  }

  try {
    const cooldown = await acquireChatCooldown(moderationId);
    if (!cooldown.allowed) {
      return jsonError("You’re sending messages too quickly.", 429, {
        "Retry-After": String(cooldown.retryAfterSeconds),
      });
    }
    if (account) {
      const rateLimit = await consumeChatRateLimit(hashIdentifier(account.accountId), "account");
      if (!rateLimit.allowed) {
        return jsonError("You’ve reached the chat message limit. Please try again later.", 429, {
          "Retry-After": String(rateLimit.retryAfterSeconds),
        });
      }
    }
  } catch (error) {
    console.error("Chat protection unavailable", error);
    return jsonError("Chat protection is temporarily unavailable.", 503);
  }

  let message;
  try {
    message = await postChatMessage({
      room,
      accountId: moderationId,
      userName,
      text: text.text,
    });
  } catch (error) {
    console.error("Chat message could not be stored", error);
    return jsonError("Chat is temporarily unavailable.", 503);
  }

  // A Discord mirror is additive only: Redis remains the source of truth, and
  // Discord outages must not turn a successfully stored chat message into a 502.
  try {
    const result = await mirrorChatMessageToDiscord({
      room,
      userName: message.userName,
      text: message.text,
    });
    if (!result.mirrored && result.reason !== "not_configured") {
      console.error("Chat Discord mirror failed", {
        reason: result.reason,
        ...(result.reason === "http_error" ? { status: result.status } : {}),
      });
    }
  } catch (error) {
    console.error("Chat Discord mirror failed", error);
  }

  return NextResponse.json(
    { message: toPublicMessage(message) },
    { status: 201, headers: { "Cache-Control": "no-store" } },
  );
}

export const GET = withApiTelemetry("/api/chat/:room/messages", "GET", getMessages);
export const POST = withApiTelemetry("/api/chat/:room/messages", "POST", postMessage);
