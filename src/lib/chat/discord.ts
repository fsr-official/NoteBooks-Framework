import "server-only";

const DISCORD_CONTENT_LIMIT = 2_000;
const DISCORD_USERNAME_LIMIT = 80;
const MIRROR_TIMEOUT_MS = 2_000;

export interface DiscordChatMirrorInput {
  userName: string;
  text: string;
  room: string;
}

export type DiscordChatMirrorResult =
  | { mirrored: true }
  | { mirrored: false; reason: "not_configured" | "timeout" | "request_failed" }
  | { mirrored: false; reason: "http_error"; status: number };

export async function mirrorChatMessageToDiscord(
  input: DiscordChatMirrorInput,
): Promise<DiscordChatMirrorResult> {
  const webhookUrl = process.env.DISCORD_COMMUNITY_WEBHOOK_URL?.trim();
  if (!webhookUrl) return { mirrored: false, reason: "not_configured" };

  const userName = input.userName.trim().slice(0, DISCORD_USERNAME_LIMIT) || "NoteBooks reader";
  const prefix = `[${input.room}] ${userName}: `;
  const text = input.text.trim().slice(0, Math.max(1, DISCORD_CONTENT_LIMIT - prefix.length));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MIRROR_TIMEOUT_MS);

  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "NoteBooks Community",
        content: `${prefix}${text}`.slice(0, DISCORD_CONTENT_LIMIT),
        allowed_mentions: { parse: [] },
      }),
      signal: controller.signal,
    });
    return response.ok
      ? { mirrored: true }
      : { mirrored: false, reason: "http_error", status: response.status };
  } catch {
    return controller.signal.aborted
      ? { mirrored: false, reason: "timeout" }
      : { mirrored: false, reason: "request_failed" };
  } finally {
    clearTimeout(timeout);
  }
}
