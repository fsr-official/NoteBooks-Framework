import "server-only";

import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { isChatRoom, type ChatMessage, type ChatRoom } from "@/lib/chat/messages";

export const CHAT_REPORT_REASONS = [
  "harassment",
  "spam",
  "personal_information",
  "other",
] as const;

export type ChatReportReason = (typeof CHAT_REPORT_REASONS)[number];
export type ChatModerationAction = "dismiss" | "hide" | "mute" | "ban";

export async function getActiveChatSanction(subjectIdentifier: string): Promise<"mute" | "ban" | null> {
  const supabase = createSupabaseAdminClient();
  const { data, error } = await supabase
    .from("chat_moderation_sanctions")
    .select("id, action, expires_at")
    .eq("subject_identifier", subjectIdentifier)
    .maybeSingle();
  if (error) throw new Error(`Chat sanction lookup failed: ${error.message}`);
  if (!data) return null;

  if (data.expires_at && Date.parse(data.expires_at) <= Date.now()) {
    const { error: deleteError } = await supabase
      .from("chat_moderation_sanctions")
      .delete()
      .eq("id", data.id);
    if (deleteError) throw new Error(`Expired chat sanction cleanup failed: ${deleteError.message}`);
    return null;
  }
  if (data.action !== "mute" && data.action !== "ban") {
    throw new Error("Chat sanction lookup returned an invalid action");
  }
  return data.action;
}

export async function createChatReport(input: {
  room: ChatRoom;
  message: ChatMessage;
  reporterAccountId: string;
  reason: ChatReportReason;
  details: string | null;
}): Promise<void> {
  const { error } = await createSupabaseAdminClient()
    .from("chat_moderation_reports")
    .insert({
      room: input.room,
      message_seq: input.message.seq,
      author_identifier: input.message.accountId,
      author_name: input.message.userName,
      message_text: input.message.text,
      reporter_account_id: input.reporterAccountId,
      reason: input.reason,
      details: input.details,
    });
  if (error) {
    if (error.code === "23505") throw new Error("duplicate_report");
    throw new Error(`Chat report could not be saved: ${error.message}`);
  }
}

export async function listChatModerationQueue() {
  const supabase = createSupabaseAdminClient();
  const [reports, sanctions] = await Promise.all([
    supabase
      .from("chat_moderation_reports")
      .select("id, room, message_seq, author_name, message_text, reason, details, created_at")
      .eq("status", "open")
      .order("created_at", { ascending: true })
      .limit(100),
    supabase
      .from("chat_moderation_sanctions")
      .select("id, subject_name, action, reason, created_at, expires_at")
      .order("created_at", { ascending: false })
      .limit(100),
  ]);
  if (reports.error) throw new Error(`Chat report queue query failed: ${reports.error.message}`);
  if (sanctions.error) throw new Error(`Chat sanctions query failed: ${sanctions.error.message}`);
  return { reports: reports.data, sanctions: sanctions.data };
}

export async function getChatReportForModeration(reportId: string): Promise<{
  room: ChatRoom;
  message_seq: number;
} | null> {
  const { data, error } = await createSupabaseAdminClient()
    .from("chat_moderation_reports")
    .select("room, message_seq")
    .eq("id", reportId)
    .eq("status", "open")
    .maybeSingle();
  if (error) throw new Error(`Chat report lookup failed: ${error.message}`);
  if (!data || !isChatRoom(data.room)) return null;
  return { room: data.room, message_seq: data.message_seq };
}

export async function applyChatModerationAction(input: {
  reportId: string;
  moderatorAccountId: string;
  action: ChatModerationAction;
  reason: string | null;
}): Promise<void> {
  const { error } = await createSupabaseAdminClient().rpc("apply_chat_moderation_action", {
    p_report_id: input.reportId,
    p_moderator_account_id: input.moderatorAccountId,
    p_action: input.action,
    p_reason: input.reason,
  });
  if (error) throw new Error(`Chat moderation action failed: ${error.message}`);
}

export async function revokeChatSanction(input: {
  sanctionId: string;
  moderatorAccountId: string;
}): Promise<void> {
  const { error } = await createSupabaseAdminClient().rpc("revoke_chat_moderation_sanction", {
    p_sanction_id: input.sanctionId,
    p_moderator_account_id: input.moderatorAccountId,
  });
  if (error) throw new Error(`Chat sanction revocation failed: ${error.message}`);
}
