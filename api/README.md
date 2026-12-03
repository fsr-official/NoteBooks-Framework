# NoteBooks Content API

The v1 API lets registered NoteBooks accounts create, inspect, and revoke API keys, then use a key to download Markdown files from enabled repositories.

Base URL: `https://<your-deployment>/api/v1`

## Create an API key

Create an account through `/register` or Supabase Auth first, supplying its chosen ID as `account_id` signup metadata. The Auth signup trigger creates its matching `public.accounts` row. GitHub OAuth users receive a generated `user-…` account ID. Then call `POST /keys` with the account's Supabase access token:

```ts
const { data, error } = await supabase.auth.signUp({
  email,
  password,
  options: { data: { account_id } },
});
```

Configure `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` for the website's Supabase client. Never use the service-role key in the client.

The signup call returns a Supabase access token when the account is authenticated. If email confirmation is enabled, wait for the user to confirm and sign in before requesting an API key.

```sh
curl --request POST "$NOTEBOOKS_URL/api/v1/keys" \
  --header "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" \
  --header "Content-Type: application/json" \
  --data '{"name":"my-content-client"}'
```

For the key-creation example, replace the `******` authorization placeholder with `Bearer $SUPABASE_ACCESS_TOKEN`. The response contains the `nbv2_...` key once. Copy it securely; only a SHA-256 hash and a short identifying prefix are stored in the database. An account can have at most five active keys. List keys with `GET /keys` and revoke a key with `DELETE /keys/{id}` using the same Supabase access token.

## Download a Markdown file

```sh
curl --get "$NOTEBOOKS_URL/api/v1/files" \
  --header "Authorization: Bearer $NOTEBOOKS_API_KEY" \
  --data-urlencode "owner=fsr-science" \
  --data-urlencode "repo=NCERT-Science" \
  --data-urlencode "path=Physics/Chapter 1.md" \
  --output "Chapter 1.md"
```

For this download example, replace the `******` authorization placeholder with `Bearer $NOTEBOOKS_API_KEY`.

Only `.md`, `.markdown`, and `.mdx` paths in enabled, non-archived repositories are downloadable. The API resolves file metadata from the catalog, fetches content pinned to the synchronized commit, verifies the Git blob SHA, and caches verified content in Redis by SHA for 24 hours. Individual files are limited to 2 MiB.

The API key is accepted only in the `Authorization: Bearer` header, never in a URL. Each API key has a token-bucket limit of 60 requests per minute (burst capacity 60). A `429` response includes `Retry-After`, `RateLimit-Limit`, and `RateLimit-Remaining`. Successful responses include an `ETag` equal to the file SHA; send `If-None-Match` to request a lightweight `304`.

Responses are `private, no-store` because they are authorized by key. Do not put keys in browser code or expose them in logs. Keys can be revoked immediately using the management endpoint.

## Batch Markdown downloads

`POST /api/v1/files/batch` accepts 1–20 unique file requests and returns their verified Markdown content and Git blob SHAs in one JSON response. Combined file content is limited to 8 MiB; the request body is limited to 32 KiB. Each item runs through the same API-key validation, SHA verification, and rate limit as an individual file request, so a batch of 20 consumes 20 requests from the per-key allowance. If one item fails, the response reports that failure rather than returning a partial batch.

```sh
curl --request POST "$NOTEBOOKS_URL/api/v1/files/batch" \
  --header "Authorization: Bearer $NOTEBOOKS_API_KEY" \
  --header "Content-Type: application/json" \
  --data '{"files":[{"owner":"fsr-science","repo":"NCERT-Science","path":"Physics/Chapter 1.md"}]}'
```

Public PDFs can be downloaded from the catalog-checked media route without an API key:

```sh
curl --get "$NOTEBOOKS_URL/api/media" \
  --data-urlencode "owner=fsr-science" \
  --data-urlencode "repo=NCERT-Science" \
  --data-urlencode "path=Physics/Reference.pdf" \
  --output "Reference.pdf"
```

The `notebooks` CLI lists the public repository/file indexes and downloads Markdown with an API key; PDF retrieval uses the public media route. Run `pnpm notebooks help` in the repository. `pnpm notebooks login --url https://<your-site> --api-key-stdin` reads a key from standard input and saves it in `~/.config/notebooks-framework/config.json` with owner-only permissions; alternatively set `NOTEBOOKS_URL` and `NOTEBOOKS_API_KEY` in the shell. Use `pnpm notebooks repos`, `pnpm notebooks ls <owner/repository> [prefix]`, and `pnpm notebooks get <owner/repository> <path> [output-file]`. `pnpm notebooks logout` removes the saved credentials.

Key-management requests are account-rate-limited: listing allows 60 requests per minute, while creation and revocation each allow 10 per minute. All limits fail closed if Redis protection is unavailable.

## Account data export and deletion

These account actions are separate from the `/api/v1` Content API and require a Supabase access token:

- `GET /api/account/data` downloads a JSON export of profile and linked-provider metadata, API-key metadata, AI usage, account-session timestamps, repository assignments and sync records, reports and moderation actions, administrative audit history, and retained community messages. Exports are bounded to 50,000 database rows and 25 MiB.
- `DELETE /api/account/data` requires a recent sign-in and the JSON body `{"confirmation":"DELETE"}`. Administrator accounts cannot be deleted. Community and moderation records are anonymized before the auth account is removed; local browser-only AI chat history is cleared by the Account settings UI, not by the API request.

Export and deletion are rate-limited independently. Account deletion requires the `20261203160000_account_data_lifecycle.sql` migration, which preserves related records when an account is removed. Apply the migration before exposing deletion in production.

## Endpoints

- `POST /api/v1/keys` — create a key; requires a valid Supabase access token and an existing application account.
- `GET /api/v1/keys` — list the caller's key metadata; requires a valid Supabase access token.
- `DELETE /api/v1/keys/{id}` — revoke one of the caller's keys; requires a valid Supabase access token.
- `GET /api/v1/files?owner=...&repo=...&path=...` — download one catalogued Markdown file; requires a NoteBooks API key.
- `POST /api/v1/files/batch` — download a bounded set of catalogued Markdown files; requires a NoteBooks API key.
- `GET /api/media?owner=...&repo=...&path=...` — serve a catalogued public media file, including PDFs; this route is outside the `/api/v1` base path and does not require an API key.

The OpenAPI contract is in [`openapi.yaml`](openapi.yaml).
