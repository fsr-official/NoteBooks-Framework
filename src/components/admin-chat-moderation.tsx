"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";
import { withTimeout } from "@/lib/with-timeout";

interface ChatReport {
  id: string;
  room: string;
  message_seq: number;
  author_name: string;
  message_text: string;
  reason: string;
  details: string | null;
  created_at: string;
}

interface ChatSanction {
  id: string;
  subject_name: string;
  action: "mute" | "ban";
  reason: string | null;
  created_at: string;
  expires_at: string | null;
}

interface ModerationQueue {
  reports: ChatReport[];
  sanctions: ChatSanction[];
}

interface ModerationApiResponse {
  error?: unknown;
  reports?: unknown;
  sanctions?: unknown;
}

const SESSION_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 20_000;

function accessToken(session: Session | null) {
  if (!session?.access_token) throw new Error("Sign in with the administrator account to continue.");
  return session.access_token;
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown date" : date.toLocaleString();
}

function reasonLabel(reason: string) {
  return ({
    harassment: "Harassment or abuse",
    spam: "Spam",
    personal_information: "Personal information",
    other: "Other concern",
  } as Record<string, string>)[reason] ?? reason;
}

export function AdminChatModeration() {
  const [session, setSession] = useState<Session | null>(null);
  const [queue, setQueue] = useState<ModerationQueue>({ reports: [], sanctions: [] });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const request = useCallback(async (path: string, token: string, options: RequestInit = {}) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(path, {
        ...options,
        headers: {
          authorization: `Bearer ${token}`,
          ...(options.body ? { "content-type": "application/json" } : {}),
          ...options.headers,
        },
        cache: "no-store",
        signal: controller.signal,
      });
      let body: ModerationApiResponse | null;
      try {
        body = await response.json() as ModerationApiResponse;
      } catch (error) {
        if (controller.signal.aborted) throw error;
        body = null;
      }
      if (!response.ok) {
        throw new Error(typeof body?.error === "string" ? body.error : `Request failed (${response.status}).`);
      }
      return body;
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error("The moderation request timed out. Check your connection and try again.");
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }, []);

  const refresh = useCallback(async () => {
    const { data, error: sessionError } = await withTimeout(
      getSupabaseBrowserClient().auth.getSession(),
      SESSION_TIMEOUT_MS,
      "Checking your sign-in timed out. Check your connection and try again.",
    );
    if (sessionError) throw sessionError;
    setSession(data.session);
    if (!data.session) return;
    const dataResponse = await request("/api/admin/chat-moderation", data.session.access_token);
    if (!dataResponse || !Array.isArray(dataResponse.reports) || !Array.isArray(dataResponse.sanctions)) {
      throw new Error("The moderation queue returned invalid data.");
    }
    setQueue(dataResponse as ModerationQueue);
  }, [request]);

  async function retryLoading() {
    setLoading(true);
    setError("");
    try {
      await refresh();
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load moderation data.");
    } finally {
      setLoading(false);
    }
  }

  async function refreshQueue() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await refresh();
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load moderation data.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let active = true;
    void Promise.resolve()
      .then(() => refresh())
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load moderation data.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [refresh]);

  async function act(payload: Record<string, string>, successMessage: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("/api/admin/chat-moderation", accessToken(session), {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      setNotice(successMessage);
      await refresh();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Unable to apply moderation action.");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    const { error: signOutError } = await getSupabaseBrowserClient().auth.signOut();
    if (signOutError) setError(signOutError.message);
    else setSession(null);
  }

  if (loading) {
    return <main className="admin-page"><p className="admin-loading">Loading chat moderation…</p></main>;
  }

  if (!session) {
    return (
      <main className="admin-page">
        <section className="admin-gate">
          <span className="admin-eyebrow">CHAT MODERATION</span>
          <h1>Administrator sign-in required.</h1>
          <p>Sign in with the designated NoteBooks administrator account to review reports.</p>
          {error && <p className="admin-error admin-notice" role="alert">{error}</p>}
          {error && <button className="admin-secondary-button" onClick={() => void retryLoading()} type="button">Retry</button>}
          <Link className="admin-primary-button" href="/login?next=%2Fadmin%2Fchat">Sign in</Link>
          <Link className="admin-register-link" href="/admin">← Admin console</Link>
        </section>
      </main>
    );
  }

  return (
    <main className="admin-page">
      <header className="admin-header">
        <div>
          <span className="admin-eyebrow">NOTEBOOKS OPERATIONS CONSOLE</span>
          <h1>Chat moderation</h1>
          <p>Review community reports, remove messages, and manage chat restrictions.</p>
        </div>
        <div className="admin-header-actions">
          <button className="admin-secondary-button" disabled={busy} onClick={() => void refreshQueue()} type="button">Refresh</button>
          <Link className="admin-secondary-button" href="/admin">Admin console</Link>
          <button className="admin-secondary-button" onClick={() => void signOut()} type="button">Sign out</button>
        </div>
      </header>

      {notice && <p className="admin-success admin-notice" role="status">{notice}</p>}
      {error && <p className="admin-error admin-notice" role="alert">{error}</p>}

      <section className="admin-section">
        <div className="admin-section-heading">
          <div><span className="admin-eyebrow">REPORT QUEUE</span><h2>Open reports</h2></div>
          <span className="admin-updated">{queue.reports.length} pending · showing up to 100</span>
        </div>
        <div className="admin-chat-report-list">
          {queue.reports.map((report) => (
            <article className="admin-repository-card admin-chat-report" key={report.id}>
              <div className="admin-repository-main">
                <div>
                  <div className="admin-repository-title">
                    <h3>{report.author_name}</h3>
                    <span className="admin-pill is-running">{reasonLabel(report.reason)}</span>
                  </div>
                  <p className="admin-chat-reported-message">{report.message_text}</p>
                  {report.details && <p><strong>Reporter details:</strong> {report.details}</p>}
                  <small>Message #{report.message_seq} · reported {formatDate(report.created_at)}</small>
                </div>
                <div className="admin-repository-actions">
                  <button className="admin-secondary-button" disabled={busy} onClick={() => void act(
                    { reportId: report.id, action: "dismiss" },
                    "Report dismissed.",
                  )} type="button">Dismiss</button>
                  <button className="admin-danger-button" disabled={busy} onClick={() => {
                    if (window.confirm("Remove this message from public chat?")) {
                      void act({ reportId: report.id, action: "hide" }, "Message removed and report resolved.");
                    }
                  }} type="button">Hide message</button>
                  <button className="admin-secondary-button" disabled={busy} onClick={() => void act(
                    { reportId: report.id, action: "mute", reason: "Chat rules violation" },
                    "Author muted for 24 hours; report resolved.",
                  )} type="button">Mute 24 hours</button>
                  <button className="admin-danger-button" disabled={busy} onClick={() => {
                    if (window.confirm(`Permanently ban ${report.author_name} from posting in community chat?`)) {
                      void act({ reportId: report.id, action: "ban", reason: "Chat rules violation" }, "Author banned from chat; report resolved.");
                    }
                  }} type="button">Ban from chat</button>
                </div>
              </div>
            </article>
          ))}
          {queue.reports.length === 0 && <p className="admin-empty">No open chat reports.</p>}
        </div>
      </section>

      <section className="admin-section">
        <div className="admin-section-heading">
          <div><span className="admin-eyebrow">ACTIVE RESTRICTIONS</span><h2>Muted and banned authors</h2></div>
        </div>
        <div className="admin-chat-report-list">
          {queue.sanctions.map((sanction) => (
            <article className="admin-event" key={sanction.id}>
              <time>{formatDate(sanction.created_at)}</time>
              <strong>{sanction.subject_name}</strong>
              <span>{sanction.action === "mute" ? `Muted until ${formatDate(sanction.expires_at ?? "")}` : "Banned from chat"}</span>
              <small>{sanction.reason || "No reason recorded."}</small>
              <button className="admin-secondary-button" disabled={busy} onClick={() => void act(
                { action: "revoke", sanctionId: sanction.id },
                `Chat restriction removed for ${sanction.subject_name}.`,
              )} type="button">Remove restriction</button>
            </article>
          ))}
          {queue.sanctions.length === 0 && <p className="admin-empty">No active chat restrictions.</p>}
        </div>
      </section>
    </main>
  );
}
