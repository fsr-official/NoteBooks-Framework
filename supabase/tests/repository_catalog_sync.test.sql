begin;

select plan(21);

create temporary table repository_sync_test_payloads (
  name text primary key,
  payload jsonb not null
) on commit drop;

insert into repository_sync_test_payloads (name, payload) values
  (
    'initial',
    jsonb_build_array(jsonb_build_object(
      'repo_owner', 'v2-test-owner',
      'repo_name', 'v2-test-repo',
      'branch', 'main',
      'class_or_stream', 'science',
      'registry_name', 'V2.0 Sync Test',
      'enabled', true,
      'empty', false,
      'fallback', null,
      'lfs', false,
      'pages', false,
      'priority', 1,
      'root', '',
      'last_commit_sha', repeat('a', 40),
      'files', jsonb_build_array(
        jsonb_build_object('path', 'chapter/keep.md', 'name', 'keep.md', 'sha', repeat('b', 40)),
        jsonb_build_object('path', 'chapter/remove.md', 'name', 'remove.md', 'sha', repeat('c', 40))
      )
    ))
  ),
  (
    'updated',
    jsonb_build_array(jsonb_build_object(
      'repo_owner', 'v2-test-owner',
      'repo_name', 'v2-test-repo',
      'branch', 'main',
      'class_or_stream', 'science',
      'registry_name', 'V2.0 Sync Test',
      'enabled', true,
      'empty', false,
      'fallback', null,
      'lfs', false,
      'pages', false,
      'priority', 1,
      'root', '',
      'last_commit_sha', repeat('d', 40),
      'files', jsonb_build_array(
        jsonb_build_object('path', 'chapter/keep.md', 'name', 'keep.md', 'sha', repeat('e', 40)),
        jsonb_build_object('path', 'chapter/added.md', 'name', 'added.md', 'sha', repeat('f', 40))
      )
    ))
  ),
  (
    'empty',
    jsonb_build_array(jsonb_build_object(
      'repo_owner', 'v2-test-owner',
      'repo_name', 'v2-test-repo',
      'branch', 'main',
      'class_or_stream', 'science',
      'registry_name', 'V2.0 Sync Test',
      'enabled', true,
      'empty', true,
      'fallback', null,
      'lfs', false,
      'pages', false,
      'priority', 1,
      'root', '',
      'last_commit_sha', repeat('7', 40),
      'files', '[]'::jsonb
    ))
  ),
  (
    'invalid',
    jsonb_build_array(jsonb_build_object(
      'repo_owner', 'v2-test-owner',
      'repo_name', 'v2-test-repo',
      'branch', 'main',
      'class_or_stream', 'science',
      'registry_name', 'V2.0 Sync Test',
      'enabled', true,
      'empty', false,
      'fallback', null,
      'lfs', false,
      'pages', false,
      'priority', 1,
      'root', '',
      'last_commit_sha', repeat('8', 40),
      'files', jsonb_build_array(
        jsonb_build_object('path', 'chapter/invalid.md', 'name', 'invalid.md', 'sha', 'not-a-git-sha')
      )
    ))
  );

select is(
  public.sync_repository_catalog((select payload from repository_sync_test_payloads where name = 'initial')),
  1,
  'initial import creates one repository'
);
select is(
  (select count(*)::integer from public.repository_entries where record_type = 'repository' and repo_owner = 'v2-test-owner'),
  1,
  'initial import creates one repository anchor'
);
select is(
  (select count(*)::integer from public.repository_entries where record_type = 'file' and file_path like 'chapter/%'),
  2,
  'initial import inserts all file rows'
);

select is(
  public.sync_repository_catalog((select payload from repository_sync_test_payloads where name = 'updated')),
  1,
  'incremental sync updates one repository'
);
select is(
  (select count(*)::integer from public.repository_entries where record_type = 'file' and repo_id = (
    select id from public.repository_entries where record_type = 'repository' and repo_owner = 'v2-test-owner'
  )),
  2,
  'incremental sync retains only current file rows'
);
select is(
  (select file_sha from public.repository_entries where record_type = 'file' and file_path = 'chapter/keep.md'),
  repeat('e', 40),
  'incremental sync updates a changed file SHA'
);
select is(
  (select file_sha from public.repository_entries where record_type = 'file' and file_path = 'chapter/added.md'),
  repeat('f', 40),
  'incremental sync inserts a new file'
);
select is(
  (select count(*)::integer from public.repository_entries where record_type = 'file' and file_path = 'chapter/remove.md'),
  0,
  'incremental sync removes files absent from the source manifest'
);

select is(
  public.sync_repository_catalog((select payload from repository_sync_test_payloads where name = 'empty')),
  1,
  'empty repository sync succeeds'
);
select is(
  (select empty from public.repository_entries where record_type = 'repository' and repo_owner = 'v2-test-owner'),
  true,
  'empty repository state is persisted'
);
select is(
  (select count(*)::integer from public.repository_entries where record_type = 'file' and repo_id = (
    select id from public.repository_entries where record_type = 'repository' and repo_owner = 'v2-test-owner'
  )),
  0,
  'empty repository sync removes stale file rows'
);

select throws_ok(
  $$select public.sync_repository_catalog((select payload from repository_sync_test_payloads where name = 'invalid'))$$,
  'P0001',
  'Invalid file entry for v2-test-owner/v2-test-repo: chapter/invalid.md',
  'invalid file SHA is rejected'
);
select is(
  (select last_commit_sha from public.repository_entries where record_type = 'repository' and repo_owner = 'v2-test-owner'),
  repeat('7', 40),
  'invalid sync rolls back repository metadata changes'
);

select ok(
  has_function_privilege('service_role', 'public.sync_repository_catalog(jsonb)', 'EXECUTE'),
  'service role can run catalog sync'
);
select ok(
  not has_function_privilege('authenticated', 'public.sync_repository_catalog(jsonb)', 'EXECUTE'),
  'authenticated role cannot run privileged catalog sync'
);
select ok(
  not has_function_privilege('anon', 'public.sync_repository_catalog(jsonb)', 'EXECUTE'),
  'anonymous role cannot run privileged catalog sync'
);
select ok(
  not has_table_privilege('anon', 'public.repository_entries', 'SELECT'),
  'anonymous role cannot read repository catalog'
);
select ok(
  has_table_privilege('authenticated', 'public.repository_entries', 'SELECT'),
  'authenticated role is subject to catalog row-level security'
);

set local role authenticated;

select is(
  (select count(*)::integer from public.repository_entries where record_type = 'repository'),
  0,
  'non-admin authenticated users cannot read repository rows'
);
select throws_ok(
  $$insert into public.repository_entries (
    record_type, branch, class_or_stream, registry_name, repo_name, repo_owner, enabled, empty, lfs, pages, root
  ) values (
    'repository', 'main', 'science', 'Unauthorized', 'unauthorized', 'unauthorized', true, false, false, false, ''
  )$$,
  '42501',
  'new row violates row-level security policy for table "repository_entries"',
  'non-admin authenticated users cannot insert repository rows'
);
select results_eq(
  $$with changed as (
    update public.repository_entries
      set registry_name = 'Unauthorized'
      where record_type = 'repository' and repo_owner = 'v2-test-owner'
      returning id
  )
  select count(*)::integer from changed$$,
  $$values (0)$$,
  'non-admin authenticated users cannot update repository rows'
);

reset role;

select * from finish();

rollback;
