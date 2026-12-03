begin;

select plan(9);

insert into public.repository_entries (
  account_id,
  branch,
  class_or_stream,
  empty,
  enabled,
  lfs,
  pages,
  record_type,
  registry_name,
  repo_name,
  repo_owner,
  root
) values (
  null,
  'main',
  'science',
  false,
  true,
  false,
  false,
  'repository',
  'Lifecycle test repository',
  'lifecycle-test-repository',
  'lifecycle-test-owner',
  ''
);

select is(
  (select account_id from public.repository_entries
    where repo_owner = 'lifecycle-test-owner' and repo_name = 'lifecycle-test-repository'),
  null::text,
  'repository catalog can retain an unassigned repository after account deletion'
);

select is(
  (
    select count(*)::integer
    from pg_constraint
    where conname in (
      'repository_entries_account_id_fkey',
      'admin_audit_events_account_id_fkey',
      'chat_moderation_reports_reporter_account_id_fkey',
      'chat_moderation_sanctions_created_by_fkey',
      'chat_moderation_audit_moderator_account_id_fkey'
    )
      and contype = 'f'
      and confdeltype = 'n'
  ),
  5,
  'all account-owned catalog and audit references use ON DELETE SET NULL'
);

select is(
  (
    select count(*)::integer
    from information_schema.columns
    where table_schema = 'public'
      and (table_name, column_name) in (
        ('admin_audit_events', 'account_id'),
        ('chat_moderation_reports', 'reporter_account_id'),
        ('chat_moderation_sanctions', 'created_by'),
        ('chat_moderation_audit', 'moderator_account_id')
      )
      and is_nullable = 'YES'
  ),
  4,
  'retained audit actor references allow account removal'
);

insert into auth.users (
  id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  raw_user_meta_data,
  created_at,
  updated_at
) values (
  '00000000-0000-4000-8000-000000000091',
  'authenticated',
  'authenticated',
  'lifecycle-user@example.test',
  '',
  now(),
  '{"account_id":"lifecycle-user","user_name":"Lifecycle User"}'::jsonb,
  now(),
  now()
);

insert into public.repository_entries (
  account_id,
  branch,
  class_or_stream,
  empty,
  enabled,
  lfs,
  pages,
  record_type,
  registry_name,
  repo_name,
  repo_owner,
  root
) values (
  'lifecycle-user',
  'main',
  'science',
  false,
  true,
  false,
  false,
  'repository',
  'Lifecycle owned repository',
  'lifecycle-owned-repository',
  'lifecycle-owner',
  ''
);

insert into public.admin_audit_events (account_id, action, resource)
values ('lifecycle-user', 'account.test', 'lifecycle-test');

insert into public.chat_moderation_reports (
  room,
  message_seq,
  author_identifier,
  author_name,
  message_text,
  reporter_account_id,
  reason
) values (
  'global',
  91,
  'lifecycle-user',
  'Lifecycle User',
  'test message',
  'lifecycle-user',
  'other'
);

insert into public.chat_moderation_sanctions (
  subject_identifier,
  subject_name,
  action,
  created_by
) values (
  'lifecycle-user',
  'Lifecycle User',
  'ban',
  'lifecycle-user'
);

insert into public.chat_moderation_audit (
  moderator_account_id,
  action,
  subject_identifier,
  subject_name
) values (
  'lifecycle-user',
  'hide',
  'lifecycle-user',
  'Lifecycle User'
);

delete from auth.users where id = '00000000-0000-4000-8000-000000000091';

select is(
  (select count(*)::integer from public.accounts where account_id = 'lifecycle-user'),
  0,
  'auth user deletion cascades to the application account'
);
select is(
  (select account_id from public.repository_entries
    where repo_owner = 'lifecycle-owner' and repo_name = 'lifecycle-owned-repository'),
  null::text,
  'repository ownership is cleared without deleting catalog content'
);
select is(
  (select account_id from public.admin_audit_events where resource = 'lifecycle-test'),
  null::text,
  'administrative audit history is retained without its deleted actor'
);
select is(
  (select reporter_account_id from public.chat_moderation_reports where message_seq = 91),
  null::text,
  'moderation reports are retained without their deleted reporter'
);
select is(
  (select created_by from public.chat_moderation_sanctions where subject_identifier = 'lifecycle-user'),
  null::text,
  'moderation sanctions are retained without their deleted moderator'
);
select is(
  (select moderator_account_id from public.chat_moderation_audit where subject_identifier = 'lifecycle-user'),
  null::text,
  'moderation audit history is retained without its deleted moderator'
);

select * from finish();
rollback;
