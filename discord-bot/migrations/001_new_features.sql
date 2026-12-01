-- ============================================================================
-- Migration 001 — run this ONCE in Supabase → SQL Editor → New query → Run.
-- Safe to re-run: every statement uses IF NOT EXISTS / IF EXISTS guards.
-- Run it BEFORE deploying the updated bot code.
-- ============================================================================

-- 1) Economy: cooldown column for /work, and bigger balances for gambling/shop
alter table economy add column if not exists last_work timestamptz;
alter table economy alter column coins type bigint;

-- 2) Persistent reminders (/remindme, /reminders, /cancelreminder)
create table if not exists reminders (
  id         bigint generated always as identity primary key,
  user_id    bigint not null,
  channel_id bigint not null,
  guild_id   bigint,
  message    text   not null,
  remind_at  timestamptz not null,
  created_at timestamptz default now()
);
create index if not exists reminders_remind_at_idx on reminders (remind_at);
create index if not exists reminders_user_idx      on reminders (user_id);

-- 3) Per-server settings (/config welcome | goodbye | autorole | logs)
create table if not exists guild_settings (
  guild_id           bigint primary key,
  welcome_channel_id bigint,
  welcome_message    text,
  goodbye_message    text,
  autorole_id        bigint,
  log_channel_id     bigint
);

-- 4) Role shop (/shop, /buy, /shopadd, /shopremove)
create table if not exists shop_items (
  id          bigint generated always as identity primary key,
  guild_id    bigint not null,
  name        text   not null,
  price       bigint not null check (price > 0),
  role_id     bigint not null,
  description text
);
create unique index if not exists shop_items_guild_name_idx on shop_items (guild_id, lower(name));

-- 5) Level role rewards (/levelrole add | remove | list)
create table if not exists level_roles (
  guild_id bigint not null,
  level    int    not null,
  role_id  bigint not null,
  primary key (guild_id, level)
);
