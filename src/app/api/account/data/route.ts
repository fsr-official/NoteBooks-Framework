import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { CHAT_MAX_STORED } from "@/lib/chat/messages";
import { anonymizeChatMessagesForAccount, listChatMessages } from "@/lib/chat/store";
import { getAuthenticatedAccount } from "@/lib/authenticated-account";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { consumeAccountDataRateLimit } from "@/lib/account-data-rate-limit";
import { withApiTelemetry } from "@/lib/api-telemetry";
import { readBoundedRequestBody } from "@/lib/read-bounded-request-body";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 500;
const MAX_EXPORTED_ROWS = 50_000;
const MAX_EXPORT_BYTES = 25 * 1024 * 1024;
interface ExportBudget {
  rows: number;
}

function jsonError(message: string, status: number, headers?: HeadersInit) {
  return NextResponse.json(
    { error: message },
    { status, headers: { "Cache-Control": "no-store", ...headers } },
  );
}

async function authenticate(request: Request) {
  try {
    const account = await getAuthenticatedAccount(request);
    if (!account) return { account: null, response: jsonError("A valid sign-in is required.", 401) };
    const token = request.headers.get("authorization")?.match(/^Bearer\s+([A-Za-z0-9._~-]+)$/)?.[1];
    const payload = token?.split(".")[1];
    let authTime: number | null = null;
    if (payload) {
      try {
        const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
        if (claims && typeof claims === "object" && typeof (claims as Record<string, unknown>).auth_time === "number") {
          authTime = (claims as { auth_time: number }).auth_time * 1000;
        }
      } catch {
        authTime = null;
      }
    }
    return { account, authTime, response: null };
  } catch (error) {
    console.error("Account data authentication failed", error);
    return { account: null, authTime: null, response: jsonError("Unable to verify your account.", 503) };
  }
}

async function rateLimit(accountId: string, action: "export" | "delete") {
  try {
    const result = await consumeAccountDataRateLimit(accountId, action);
    if (!result.allowed) {
      return jsonError("Please wait before repeating this account action.", 429, {
        "Retry-After": String(result.retryAfterSeconds),
      });
    }
    return null;
  } catch (error) {
    console.error("Account data rate limiter unavailable", error);
    return jsonError("Account data protection is temporarily unavailable.", 503);
  }
}

async function collectRows(
  label: string,
  fetchPage: (from: number, to: number) => PromiseLike<{
    data: unknown[] | null;
    error: { message: string } | null;
  }>,
  budget: ExportBudget,
): Promise<unknown[]> {
  const rows: unknown[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await fetchPage(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`${label}: ${error.message}`);
    if (!data) throw new Error(`${label}: database returned no result`);
    rows.push(...data);
    budget.rows += data.length;
    if (budget.rows > MAX_EXPORTED_ROWS) throw new Error("Export exceeds the supported row limit");
    if (data.length < PAGE_SIZE) return rows;
  }
}

async function exportAccountData(request: Request) {
  const { account, response } = await authenticate(request);
  if (response) return response;
  if (!account) return jsonError("Account authentication failed.", 401);
  const limited = await rateLimit(account.accountId, "export");
  if (limited) return limited;

  try {
    const supabase = createSupabaseAdminClient();
    const budget = { rows: 0 };
    const collect = (
      label: string,
      fetchPage: Parameters<typeof collectRows>[1],
    ) => collectRows(label, fetchPage, budget);
    const [
      profile,
      apiKeys,
      usage,
      repositories,
      syncRuns,
      authoredReports,
      receivedReports,
      sanctions,
      subjectModerationAudit,
      actorModerationAudit,
      accountSessions,
      auditEvents,
      messages,
    ] = await Promise.all([
      supabase.from("accounts")
        .select("account_id, user_name, role, github_user_id, github_username, created_at, updated_at")
        .eq("auth_user_id", account.user.id)
        .maybeSingle(),
      collect("API keys", (from, to) => supabase.from("api_keys")
        .select("id, name, key_prefix, created_at, expires_at, last_used_at, revoked_at")
        .eq("account_id", account.accountId)
        .order("created_at", { ascending: true })
        .range(from, to)),
      collect("AI usage", (from, to) => supabase.from("ai_usage_events")
        .select("request_id, model, key_slot, prompt_tokens, completion_tokens, created_at")
        .eq("account_id", account.accountId)
        .order("created_at", { ascending: true })
        .range(from, to)),
      collect("Repository assignments", (from, to) => supabase.from("repository_entries")
        .select("id, registry_name, repo_owner, repo_name, branch, class_or_stream, enabled, archived_at, last_commit_sha, created_at, updated_at")
        .eq("record_type", "repository")
        .eq("account_id", account.accountId)
        .order("created_at", { ascending: true })
        .range(from, to)),
      collect("Repository sync history", (from, to) => supabase.from("repository_sync_runs")
        .select("repo_owner, repo_name, branch, commit_sha, status, started_at, completed_at, error_code, file_count")
        .eq("requested_by", account.accountId)
        .order("started_at", { ascending: true })
        .range(from, to)),
      collect("Moderation reports", (from, to) => supabase.from("chat_moderation_reports")
        .select("id, room, message_seq, author_identifier, author_name, message_text, reason, details, status, created_at, resolved_at")
        .eq("reporter_account_id", account.accountId)
        .order("created_at", { ascending: true })
        .range(from, to)),
      collect("Reports about this account", (from, to) => supabase.from("chat_moderation_reports")
        .select("id, room, message_seq, author_identifier, author_name, message_text, reason, details, status, created_at, resolved_at")
        .eq("author_identifier", account.accountId)
        .order("created_at", { ascending: true })
        .range(from, to)),
      collect("Moderation sanctions", (from, to) => supabase.from("chat_moderation_sanctions")
        .select("subject_name, action, reason, created_at, expires_at")
        .eq("subject_identifier", account.accountId)
        .order("created_at", { ascending: true })
        .range(from, to)),
      collect("Moderation actions about this account", (from, to) => supabase.from("chat_moderation_audit")
        .select("id, action, subject_name, reason, created_at")
        .eq("subject_identifier", account.accountId)
        .order("created_at", { ascending: true })
        .range(from, to)),
      collect("Moderation actions by this account", (from, to) => supabase.from("chat_moderation_audit")
        .select("id, action, subject_name, reason, created_at")
        .eq("moderator_account_id", account.accountId)
        .order("created_at", { ascending: true })
        .range(from, to)),
      collect("Account sessions", (from, to) => supabase.from("account_sessions")
        .select("created_at, updated_at")
        .eq("auth_user_id", account.user.id)
        .order("created_at", { ascending: true })
        .range(from, to)),
      collect("Administrative audit history", (from, to) => supabase.from("admin_audit_events")
        .select("action, resource, details, created_at")
        .eq("account_id", account.accountId)
        .order("created_at", { ascending: true })
        .range(from, to)),
      listChatMessages("global", null, CHAT_MAX_STORED),
    ]);

    if (profile.error) throw new Error(`Account profile: ${profile.error.message}`);
    if (!profile.data) return jsonError("Account profile was not found.", 404);
    const communityMessages = messages
      .filter((message) => message.accountId === account.accountId)
      .map((message) => ({
        seq: message.seq,
        room: message.room,
        userName: message.userName,
        text: message.text,
        ...(message.moderated ? { moderated: true } : {}),
        createdAt: message.createdAt,
      }));
    const moderationReports = [...new Map(
      [...authoredReports, ...receivedReports]
        .map((report) => [(report as { id: string }).id, report]),
    ).values()];
    const moderationAuditHistory = [...new Map(
      [...subjectModerationAudit, ...actorModerationAudit]
        .map((event) => [(event as { id: number }).id, event]),
    ).values()];

    const exportPayload = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      account: { ...profile.data, email: account.user.email ?? null },
      apiKeys,
      aiUsage: usage,
      accountSessions,
      repositoryAssignments: repositories,
      repositorySyncHistory: syncRuns,
      moderationReports,
      moderationSanctions: sanctions,
      moderationAuditHistory,
      adminAuditHistory: auditEvents,
      communityMessages,
      localDataNote: "AI chat history is stored only in this browser and is not included in server exports.",
    };
    const serialized = JSON.stringify(exportPayload);
    if (Buffer.byteLength(serialized) > MAX_EXPORT_BYTES) {
      return jsonError("Account export exceeds the supported size.", 413);
    }

    return new Response(serialized, {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Disposition": `attachment; filename="notebooks-account-export-${new Date().toISOString().slice(0, 10)}.json"`,
        "Content-Type": "application/json; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("Account data export failed", error);
    return jsonError("Unable to prepare a complete account export.", 503);
  }
}

async function deleteAccount(request: Request) {
  const { account, authTime, response } = await authenticate(request);
  if (response) return response;
  if (!account) return jsonError("Account authentication failed.", 401);
  const limited = await rateLimit(account.accountId, "delete");
  if (limited) return limited;

  if (account.role === "admin") {
    return jsonError("Transfer administrator access before deleting this account.", 409);
  }
  const now = Date.now();
  if (authTime === null || !Number.isFinite(authTime) || authTime > now || now - authTime > 15 * 60 * 1000) {
    return jsonError("Sign out and sign in again before deleting your account.", 428);
  }

  let body: unknown;
  try {
    const raw = await readBoundedRequestBody(request, 1024);
    if (raw === null) return jsonError("Request body is too large.", 413);
    body = JSON.parse(raw);
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }
  if (!body || typeof body !== "object" || (body as Record<string, unknown>).confirmation !== "DELETE") {
    return jsonError("Type DELETE to confirm account deletion.", 400);
  }

  const supabase = createSupabaseAdminClient();
  const tombstone = `deleted:${randomUUID()}`;
  try {
    await anonymizeChatMessagesForAccount(account.accountId);

    const [reports, sanctions, moderationAudit] = await Promise.all([
      supabase.from("chat_moderation_reports")
        .update({ author_identifier: tombstone, author_name: "Deleted user" })
        .eq("author_identifier", account.accountId),
      supabase.from("chat_moderation_sanctions")
        .update({ subject_identifier: tombstone, subject_name: "Deleted user" })
        .eq("subject_identifier", account.accountId),
      supabase.from("chat_moderation_audit")
        .update({ subject_identifier: tombstone, subject_name: "Deleted user" })
        .eq("subject_identifier", account.accountId),
    ]);
    const dbError = reports.error ?? sanctions.error ?? moderationAudit.error;
    if (dbError) throw dbError;

    const { error } = await supabase.auth.admin.deleteUser(account.user.id);
    if (error) throw error;
  } catch (error) {
    console.error("Account deletion failed", error);
    return jsonError("Account deletion could not be completed. Any community posts already processed were anonymized; you can safely retry.", 503);
  }

  return NextResponse.json(
    { status: "deleted" },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export const GET = withApiTelemetry("/api/account/data", "GET", exportAccountData);
export const DELETE = withApiTelemetry("/api/account/data", "DELETE", deleteAccount);
