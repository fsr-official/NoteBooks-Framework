alter table public.repository_entries
  drop constraint repository_entries_record_shape;

alter table public.repository_entries
  add constraint repository_entries_record_shape check (
    (
      record_type = 'repository'
      and branch is not null
      and btrim(branch) <> ''
      and class_or_stream is not null
      and class_or_stream in ('lowersecondary', 'science', 'commerce', 'humanities', 'developer')
      and enabled is not null
      and empty is not null
      and lfs is not null
      and pages is not null
      and root is not null
      and file_name is null
      and file_path is null
      and file_sha is null
      and repo_id is null
      and repo_name is not null
      and btrim(repo_name) <> ''
      and repo_owner is not null
      and btrim(repo_owner) <> ''
      and registry_name is not null
      and btrim(registry_name) <> ''
    )
    or
    (
      record_type = 'file'
      and account_id is null
      and archived_at is null
      and branch is null
      and class_or_stream is null
      and enabled is null
      and empty is null
      and fallback is null
      and file_name is not null
      and file_name <> ''
      and file_path is not null
      and file_path <> ''
      and file_path !~ '(^/|(^|/)\.\.(/|$))'
      and file_sha is not null
      and file_sha <> ''
      and lfs is null
      and last_commit_sha is null
      and last_updated_at is null
      and pages is null
      and priority is null
      and repo_id is not null
      and repo_name is null
      and repo_owner is null
      and registry_name is null
      and root is null
    )
  );

alter table public.repository_entries
  drop constraint repository_entries_account_id_fkey,
  add constraint repository_entries_account_id_fkey
    foreign key (account_id)
    references public.accounts (account_id)
    on update cascade
    on delete set null;

alter table public.admin_audit_events
  alter column account_id drop not null,
  drop constraint admin_audit_events_account_id_fkey,
  add constraint admin_audit_events_account_id_fkey
    foreign key (account_id)
    references public.accounts (account_id)
    on update cascade
    on delete set null;

alter table public.chat_moderation_reports
  alter column reporter_account_id drop not null,
  drop constraint chat_moderation_reports_reporter_account_id_fkey,
  add constraint chat_moderation_reports_reporter_account_id_fkey
    foreign key (reporter_account_id)
    references public.accounts (account_id)
    on update cascade
    on delete set null;

alter table public.chat_moderation_sanctions
  alter column created_by drop not null,
  drop constraint chat_moderation_sanctions_created_by_fkey,
  add constraint chat_moderation_sanctions_created_by_fkey
    foreign key (created_by)
    references public.accounts (account_id)
    on update cascade
    on delete set null;

alter table public.chat_moderation_audit
  alter column moderator_account_id drop not null,
  drop constraint chat_moderation_audit_moderator_account_id_fkey,
  add constraint chat_moderation_audit_moderator_account_id_fkey
    foreign key (moderator_account_id)
    references public.accounts (account_id)
    on update cascade
    on delete set null;
