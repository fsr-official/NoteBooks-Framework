"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";
import { clearReaderChatHistory } from "@/lib/reader-chat-storage";

interface ApiKey {
  id: string;
  name: string;
  key_prefix: string;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
}

async function getAccessToken(): Promise<string> {
  const { data, error } = await getSupabaseBrowserClient().auth.getSession();
  if (error) throw error;
  if (!data.session) throw new Error("Your session expired. Sign in again to continue.");
  return data.session.access_token;
}

export function AccountDataControls() {
  const router = useRouter();
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [keyName, setKeyName] = useState("");
  const [newKey, setNewKey] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    void runKeyAction(loadKeys);
  }, []);

  async function loadKeys() {
    const token = await getAccessToken();
    const response = await fetch("/api/v1/keys", {
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    const result = await response.json() as { keys?: ApiKey[]; error?: string };
    if (!response.ok) throw new Error(result.error || "Unable to load API keys.");
    setKeys(result.keys ?? []);
  }

  async function runKeyAction(action: () => Promise<void>) {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      await action();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "The request could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  async function createKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await runKeyAction(async () => {
      const token = await getAccessToken();
      const response = await fetch("/api/v1/keys", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: keyName }),
      });
      const result = await response.json() as { apiKey?: string; error?: string };
      if (!response.ok || !result.apiKey) throw new Error(result.error || "Unable to create API key.");
      setNewKey(result.apiKey);
      setKeyName("");
      await loadKeys();
      setNotice("API key created. Copy it now; it cannot be shown again.");
    });
  }

  async function revokeKey(id: string) {
    await runKeyAction(async () => {
      const token = await getAccessToken();
      const response = await fetch(`/api/v1/keys/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "Unable to revoke API key.");
      await loadKeys();
      setNotice("API key revoked.");
    });
  }

  async function exportData() {
    await runKeyAction(async () => {
      const token = await getAccessToken();
      const response = await fetch("/api/account/data", {
        headers: { authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (!response.ok) {
        const result = await response.json() as { error?: string };
        throw new Error(result.error || "Unable to export account data.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `notebooks-account-export-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setNotice("Your account export was downloaded.");
    });
  }

  async function deleteAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (confirmation !== "DELETE") {
      setError("Type DELETE exactly to confirm account deletion.");
      return;
    }
    await runKeyAction(async () => {
      const token = await getAccessToken();
      const response = await fetch("/api/account/data", {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ confirmation }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "Unable to delete account.");
      clearReaderChatHistory();
      await getSupabaseBrowserClient().auth.signOut({ scope: "local" });
      router.replace("/");
    });
  }

  return (
    <>
      <section className="account-connected-logins" aria-labelledby="account-api-keys-title">
        <h2 id="account-api-keys-title">Developer API keys</h2>
        <p className="account-data-description">Create keys for the NoteBooks Content API. Keep them private; a new key is shown only once.</p>
        <form className="account-api-key-form" onSubmit={(event) => void createKey(event)}>
          <label>
            Key name
            <input
              maxLength={64}
              required
              value={keyName}
              onChange={(event) => setKeyName(event.target.value)}
              placeholder="My content client"
            />
          </label>
          <button className="auth-link-button" type="submit" disabled={busy}>Create API key</button>
        </form>
        {newKey && <p className="account-api-key-secret"><strong>Copy this key now:</strong><code>{newKey}</code></p>}
        <ul className="account-api-key-list">
          {keys.filter((key) => !key.revoked_at).map((key) => (
            <li key={key.id}>
              <span><strong>{key.name}</strong><small>{key.key_prefix}… · created {new Date(key.created_at).toLocaleDateString()}</small></span>
              <button className="auth-link-button" type="button" disabled={busy} onClick={() => void revokeKey(key.id)}>Revoke</button>
            </li>
          ))}
          {keys.length === 0 && <li>No API keys yet.</li>}
        </ul>
        <button className="auth-link-button" type="button" disabled={busy} onClick={() => void runKeyAction(loadKeys)}>Refresh keys</button>
      </section>

      <section className="account-danger-zone" aria-labelledby="account-data-title">
        <h2 id="account-data-title">Account data</h2>
        <p>Download your server-held account data as JSON. Browser-only AI chat history is not included in the export.</p>
        <button className="auth-link-button" type="button" disabled={busy} onClick={() => void exportData()}>Download account data</button>
        <form className="account-delete-form" onSubmit={(event) => void deleteAccount(event)}>
          <label>
            To permanently delete your account, type DELETE
            <input
              autoComplete="off"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              aria-label="Type DELETE to confirm account deletion"
            />
          </label>
          <button className="account-delete-button" type="submit" disabled={busy}>Delete account</button>
        </form>
      </section>
      {(notice || error) && <p role={error ? "alert" : "status"} className={`auth-feedback ${error ? "auth-error" : "auth-success"}`}>{error || notice}</p>}
    </>
  );
}
