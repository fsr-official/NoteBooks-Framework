-- Channel routing, member verification, and private Discord AI quota.
-- Run after 001_new_features.sql and before deploying the updated bot.

alter table public.guild_settings
  add column if not exists bot_commands_channel_id bigint,
  add column if not exists study_support_channel_id bigint,
  add column if not exists verify_channel_id bigint,
  add column if not exists verified_role_id bigint,
  add column if not exists verify_timeout_minutes integer;

create table if not exists public.pending_verifications (
  guild_id bigint not null,
  user_id bigint not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);
create index if not exists pending_verifications_expiry_idx
  on public.pending_verifications (expires_at);

create table if not exists public.discord_ai_daily_usage (
  guild_id bigint not null,
  user_id bigint not null,
  usage_date date not null,
  request_count integer not null default 0 check (request_count >= 0),
  primary key (guild_id, user_id, usage_date)
);
create index if not exists discord_ai_daily_usage_date_idx
  on public.discord_ai_daily_usage (usage_date);

alter table public.pending_verifications enable row level security;
alter table public.discord_ai_daily_usage enable row level security;

revoke all on public.pending_verifications from anon, authenticated;
revoke all on public.discord_ai_daily_usage from anon, authenticated;
revoke all on public.discord_ai_daily_usage from public;
grant all on public.pending_verifications to service_role;

create or replace function public.consume_discord_ai_quota(
  p_guild_id bigint,
  p_user_id bigint
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_usage_date date := (pg_catalog.now() at time zone 'UTC')::date;
  v_user_count integer;
  v_guild_count integer;
begin
  if p_guild_id is null or p_guild_id <= 0 or p_user_id is null or p_user_id <= 0 then
    return false;
  end if;

  -- Serialize requests per server so user and server caps cannot be raced.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_guild_id::text || ':' || v_usage_date::text, 0)
  );

  delete from public.discord_ai_daily_usage
    where usage_date < v_usage_date - 30;

  select coalesce(sum(request_count), 0)::integer
    into v_user_count
    from public.discord_ai_daily_usage
    where guild_id = p_guild_id
      and user_id = p_user_id
      and usage_date = v_usage_date;

  select coalesce(sum(request_count), 0)::integer
    into v_guild_count
    from public.discord_ai_daily_usage
    where guild_id = p_guild_id
      and usage_date = v_usage_date;

  if v_user_count >= 10 or v_guild_count >= 150 then
    return false;
  end if;

  insert into public.discord_ai_daily_usage (guild_id, user_id, usage_date, request_count)
  values (p_guild_id, p_user_id, v_usage_date, 1)
  on conflict (guild_id, user_id, usage_date)
  do update set request_count = public.discord_ai_daily_usage.request_count + 1;

  return true;
end;
$$;

revoke all on function public.consume_discord_ai_quota(bigint, bigint) from public, anon, authenticated;
grant execute on function public.consume_discord_ai_quota(bigint, bigint) to service_role;
