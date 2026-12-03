create table public.chat_moderation_reports (
  id uuid primary key default gen_random_uuid(),
  room text not null check (room in ('global')),
  message_seq bigint not null check (message_seq > 0),
  author_identifier text not null check (char_length(author_identifier) <= 200),
  author_name text not null check (char_length(author_name) <= 80),
  message_text text not null check (char_length(message_text) <= 500),
  reporter_account_id text not null references public.accounts (account_id) on update cascade on delete restrict,
  reason text not null check (reason in ('harassment', 'spam', 'personal_information', 'other')),
  details text check (details is null or char_length(details) <= 500),
  status text not null default 'open' check (status in ('open', 'resolved')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by text references public.accounts (account_id) on update cascade on delete set null,
  unique (room, message_seq, reporter_account_id)
);

create index chat_moderation_reports_queue_idx
  on public.chat_moderation_reports (created_at)
  where status = 'open';

create table public.chat_moderation_sanctions (
  id uuid primary key default gen_random_uuid(),
  subject_identifier text not null unique check (char_length(subject_identifier) <= 200),
  subject_name text not null check (char_length(subject_name) <= 80),
  action text not null check (action in ('mute', 'ban')),
  reason text check (reason is null or char_length(reason) <= 500),
  created_by text not null references public.accounts (account_id) on update cascade on delete restrict,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  check (action <> 'mute' or expires_at is not null),
  check (action <> 'ban' or expires_at is null)
);

create table public.chat_moderation_audit (
  id bigint generated always as identity primary key,
  moderator_account_id text not null references public.accounts (account_id) on update cascade on delete restrict,
  action text not null check (action in ('dismiss', 'hide', 'mute', 'ban', 'sanction_revoked')),
  report_id uuid references public.chat_moderation_reports (id) on delete set null,
  sanction_id uuid,
  subject_identifier text check (subject_identifier is null or char_length(subject_identifier) <= 200),
  subject_name text check (subject_name is null or char_length(subject_name) <= 80),
  reason text check (reason is null or char_length(reason) <= 500),
  created_at timestamptz not null default now()
);

create index chat_moderation_audit_created_at_idx
  on public.chat_moderation_audit (created_at desc);

alter table public.chat_moderation_reports enable row level security;
alter table public.chat_moderation_sanctions enable row level security;
alter table public.chat_moderation_audit enable row level security;

revoke all on public.chat_moderation_reports from public, anon, authenticated;
revoke all on public.chat_moderation_sanctions from public, anon, authenticated;
revoke all on public.chat_moderation_audit from public, anon, authenticated;
grant select, insert, update, delete on public.chat_moderation_reports to service_role;
grant select, insert, update, delete on public.chat_moderation_sanctions to service_role;
grant select, insert, update, delete on public.chat_moderation_audit to service_role;
grant usage, select on sequence public.chat_moderation_audit_id_seq to service_role;

create function public.apply_chat_moderation_action(
  p_report_id uuid,
  p_moderator_account_id text,
  p_action text,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  report public.chat_moderation_reports%rowtype;
  expires timestamptz;
begin
  if p_action is null or p_action not in ('dismiss', 'hide', 'mute', 'ban')
    or p_reason is not null and char_length(p_reason) > 500
  then
    raise exception 'Invalid chat moderation action';
  end if;

  select *
    into report
    from public.chat_moderation_reports
    where id = p_report_id and status = 'open'
    for update;
  if not found then
    raise exception 'Open chat report not found';
  end if;

  if p_action = 'mute' or p_action = 'ban' then
    expires := case when p_action = 'mute' then now() + interval '24 hours' else null end;
    insert into public.chat_moderation_sanctions (
      subject_identifier, subject_name, action, reason, created_by, expires_at
    ) values (
      report.author_identifier, report.author_name, p_action, p_reason, p_moderator_account_id, expires
    )
    on conflict (subject_identifier) do update set
      subject_name = excluded.subject_name,
      action = excluded.action,
      reason = excluded.reason,
      created_by = excluded.created_by,
      created_at = now(),
      expires_at = excluded.expires_at;
  end if;

  update public.chat_moderation_reports
    set status = 'resolved',
        resolved_at = now(),
        resolved_by = p_moderator_account_id
    where id = p_report_id;

  insert into public.chat_moderation_audit (
    moderator_account_id, action, report_id, subject_identifier, subject_name, reason
  ) values (
    p_moderator_account_id, p_action, p_report_id, report.author_identifier, report.author_name, p_reason
  );
end;
$$;

create function public.revoke_chat_moderation_sanction(
  p_sanction_id uuid,
  p_moderator_account_id text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  sanction public.chat_moderation_sanctions%rowtype;
begin
  select *
    into sanction
    from public.chat_moderation_sanctions
    where id = p_sanction_id
    for update;
  if not found then
    raise exception 'Chat sanction not found';
  end if;

  delete from public.chat_moderation_sanctions where id = p_sanction_id;
  insert into public.chat_moderation_audit (
    moderator_account_id, action, sanction_id, subject_identifier, subject_name, reason
  ) values (
    p_moderator_account_id, 'sanction_revoked', p_sanction_id,
    sanction.subject_identifier, sanction.subject_name, sanction.reason
  );
end;
$$;

revoke all on function public.apply_chat_moderation_action(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.apply_chat_moderation_action(uuid, text, text, text) to service_role;
revoke all on function public.revoke_chat_moderation_sanction(uuid, text)
  from public, anon, authenticated;
grant execute on function public.revoke_chat_moderation_sanction(uuid, text) to service_role;
