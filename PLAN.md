# NoteBooks Framework v2.x status

This roadmap replaces the deleted historical `PLAN.md`. Statuses distinguish code present in this checkout from production operations that this session could not independently verify.

## Previously verified operational checks

| Check | Status | Evidence basis |
|---|---|---|
| 1 | Complete | Confirmed by the project owner as verified previously |
| 2 | Complete | Confirmed by the project owner as verified previously |
| 3 | Complete | Confirmed by the project owner as verified previously |
| 4 | Complete | Confirmed by the project owner as verified previously |
| 5 | Complete | Confirmed by the project owner as verified previously |
| 6 | Complete | Confirmed by the project owner as verified previously |
| 7 | Complete | Confirmed by the project owner as verified previously |
| 8 | Complete | Confirmed by the project owner as verified previously |
| 9 | Complete | Confirmed by the project owner as verified previously |
| 10 | Complete | Confirmed by the project owner as verified previously |

These are user-confirmed outcomes, not newly reproduced in this checkout. Backup/restore rehearsal is separate and remains **skipped** because the required Supabase backup feature is paid; it is not counted as passed.

## Version status

| Version | Status | Notes |
|---|---|---|
| v2.0.x | Core implementation complete; one bootstrap input remains unavailable here | The shared Supabase catalog, public indexes, reader, signed update path, and reconciliation workflow exist. The importer expects `GITHUB-REPOSITORIES.md`, which is not tracked in this checkout. |
| v2.1.x | Implemented | Desmos 2D/3D, renderer work, MDX path, and account/anonymous AI rate limits are present. |
| v2.2.x | Complete per owner-confirmed checks | Admin console, repository/content controls, sync history, and index rebuild operations are present. |
| v2.3.x | Code complete; deploy the account-lifecycle migration before production use | Account export/deletion, API-key controls, AI usage summaries, privacy, AI-use, and Terms pages are implemented. The sole administrator cannot self-delete. |
| v2.4.x | Code complete; live deployment exercise remains environment-dependent | API keys, single and bounded batch Markdown delivery, public PDF/media delivery, a token-based CLI, API rate limits, and local API documentation/OpenAPI are present. |

## v2.3.x — account lifecycle

- [x] Account-owned API-key creation, listing, and revocation in Account settings.
- [x] Server-held account-data JSON export with pagination and bounded export size.
- [x] Explicitly confirmed account deletion; administrator deletion is blocked.
- [x] Community content and moderation identity anonymization before account removal.
- [x] Privacy, AI Usage, and Terms of Use pages.
- [x] Account export/deletion rate limits fail closed when Redis protection is unavailable.
- [ ] Apply `supabase/migrations/20261203160000_account_data_lifecycle.sql` in the intended Supabase environment before deploying account deletion.
- [ ] Perform a fresh-account export/deletion exercise in a non-production environment, including retained audit/report records.
- [ ] Have the Terms and privacy language reviewed for the operator's legal and product requirements.

## v2.4.x — API and CLI

- [x] API keys are stored as hashes; secret material is shown only when created.
- [x] Single Markdown download is commit-pinned and Git-blob-SHA verified.
- [x] Batch Markdown endpoint accepts at most 20 unique requests, bounds request size to 32 KiB and serialized output to 8 MiB, and applies per-file API-key limits.
- [x] API-key list/create/revoke routes have account-scoped limits and fail closed.
- [x] Public catalogued PDFs/media are served through `/api/media`.
- [x] `pnpm notebooks` supports public repository/file browsing, API-key login from stdin, logout, Markdown download, and PDF retrieval.
- [x] `api/README.md` and `api/openapi.yaml` describe the local API contract.
- [ ] Exercise the CLI and single/batch API against a deployed non-production environment with a test API key.
- [ ] Publish the updated API reference to the separately maintained Developers content repository if that remains the canonical `/developers/api` source.

## Remaining repository operation

- [ ] Restore or replace the missing `GITHUB-REPOSITORIES.md` importer input before using `pnpm repos:sync` or `pnpm repos:sync:apply`.
- [ ] Continue to treat paid Supabase backup/restore rehearsal as skipped unless the plan or feature availability changes.

