# 🤖 ManEater Bot

A standalone Discord bot with persistent data via **Supabase** and study-support AI powered by **Groq**. It runs separately from the Next.js website and must be deployed as its own process or service.

---

## ✨ Features

### 🛡️ Moderation
| Command | Permission | Description |
|---|---|---|
| `/kick @user [reason]` | Kick Members | Kick a member |
| `/ban @user [reason]` | Ban Members | Ban a member |
| `/unban <user/id>` | Ban Members | Unban a user |
| `/timeout @user <duration> [reason]` | Moderate Members | Mute a member for up to 28 days (e.g. `10m`, `2h`, `1h30m`) |
| `/untimeout @user` | Moderate Members | Remove a timeout |
| `/warn @user [reason]` | Manage Messages | Warn a member (saved to DB) |
| `/warnings @user` | Everyone | View warnings for a member |
| `/clearwarns @user` | Manage Messages | Clear all warnings for a member |
| `/purge <1-100>` | Manage Messages | Bulk delete messages |
| `/slowmode <seconds> [#channel]` | Manage Channels | Set slowmode (`0` turns it off) |
| `/lock [#channel] [reason]` | Manage Channels | Stop `@everyone` from sending messages |
| `/unlock [#channel]` | Manage Channels | Undo `/lock` |

> Moderation commands enforce **role hierarchy** (you can't act on someone at or above your top role, and neither can the bot) and re-check permissions at runtime. Every action is also posted to the log channel if you set one with `/config logs`.

### ⚙️ Server Config (needs *Manage Server*)
| Command | Description |
|---|---|
| `/config welcome #channel [message]` | Post a welcome message for new members |
| `/config goodbye [message]` | Post a message in the welcome channel when someone leaves |
| `/config autorole @role` | Give every new (non-bot) member a role automatically |
| `/config logs #channel` | Log joins, leaves, message edits/deletes and mod actions |
| `/config bot-channel #channel` | Restrict general bot commands to `#bot-chat` |
| `/config study-support <forum>` | Restrict `/ask` to threads in the study-support forum |
| `/config verify #channel @role [timeout]` | Require new members to type exactly `accept`; any other message kicks them immediately, while no response kicks them after the timeout |
| `/config view` | Show the current settings |
| `/config clear <setting>` | Turn a setting off |

Message placeholders: `{user}` (mention), `{name}`, `{server}`, `{count}` (member count).

> ⚠️ The log channel records the **content of edited and deleted messages**. Only point it at a private staff channel.
>
> Configure channel routing after applying the database migrations. `#verify` also requires the bot's **Manage Roles** and **Kick Members** permissions. Give unverified members access only to `#verify`; grant access to member channels through the verified role. The bot cannot configure Discord's category/channel permission overwrites for you.

### 🔧 Utility
| Command | Description |
|---|---|
| `/remindme <time> <message>` | Set a reminder (e.g. `10m`, `2h`, `1d`, `1h30m` — up to 30 days). **Survives bot restarts** |
| `/reminders` | List your active reminders |
| `/cancelreminder <id>` | Cancel a reminder |
| `/weather <city>` | Get current weather for any city |
| `/translate <lang> <text>` | Translate text (e.g. lang: `es`, `fr`, `ja`) |
| `/define <word>` | Dictionary definition |
| `/calc <expression>` | Calculator — `+ - * / // % ** ^` and parentheses (safe, no code execution) |
| `/choose <a, b, c>` | Pick one option at random |
| `/avatar [@user]` | Show someone's avatar |
| `/ping` | Bot latency |
| `/serverinfo` | Show server statistics |
| `/userinfo [@user]` | Show user info |

### 🎮 Fun & Games
| Command | Description |
|---|---|
| `/8ball <question>` | Ask the magic 8-ball |
| `/trivia` | Live trivia — first to answer wins! |
| `/poll <question> <opt1> <opt2> ...` | Create a reaction poll (up to 5 options) |
| `/roll [NdN]` | Roll dice (e.g. `2d6`, `1d20`) |
| `/coinflip` | Flip a coin |
| `/rps <rock/paper/scissors>` | Play rock paper scissors |
| `/joke` | Random joke |
| `/cat` / `/dog` | Random cat / dog picture |
| `/fact` | Random fact |
| `/ship @user [@user]` | Compatibility meter |

### ⭐ Levels & Economy
| Command | Description |
|---|---|
| `/rank [@user]` | Show XP rank |
| `/leaderboard` | Top 10 XP leaderboard |
| `/levelrole add <level> @role` | *(Manage Roles)* Award a role at a level (also `remove`, `list`) |
| `/balance [@user]` | Check coin balance |
| `/daily` | Claim 200 coins every 24 hours |
| `/work` | Earn 50–150 coins once an hour |
| `/give @user <amount>` | Give coins to someone |
| `/gamble <amount>` | 50/50 coin flip — double or nothing |
| `/slots <bet>` | Slot machine: pair = +50%, three of a kind = ×5, 💎💎💎 = ×10 |
| `/richest` | Top 10 richest members |
| `/shop` | Browse the role shop |
| `/buy <item>` | Buy a role from the shop |
| `/shopadd <name> <price> @role [description]` | *(Manage Roles)* Add a role to the shop |
| `/shopremove <item>` | *(Manage Roles)* Remove an item |

> XP is earned automatically by chatting (1 message per minute counts). Level-up announcements post in the channel and hand out any role rewards set with `/levelrole`.

### 📚 Study support (Groq)
| Command | Description |
|---|---|
| `/ask <question>` | Answer one study or learning question; available only in the configured study-support forum and its threads |

`/ask` has a 15-second per-user cooldown, a limit of 10 questions per user per day, and a 150-question daily cap per server. Quota is persistent and separate from the website's AI quota and provider key. Other general bot commands are available only in the configured `#bot-chat`; moderator `/config` commands remain available elsewhere for setup.

### 📖 Help
`/help` lists every command. It builds itself from the loaded cogs, so new commands show up automatically.

---

## 🚀 Setup

### 1. Create a Discord Bot

1. Go to [discord.com/developers/applications](https://discord.com/developers/applications) → **New Application**
2. Navigate to **Bot** → **Add Bot**
3. Under **Privileged Gateway Intents**, enable:
   - ✅ Server Members Intent
   - ✅ Message Content Intent
4. Copy the **Token**
5. Under **OAuth2 → URL Generator**, select scopes `bot` + `applications.commands`
6. Add permissions: `View Channels`, `Send Messages`, `Embed Links`, `Read Message History`, `Add Reactions`, `Manage Messages`, `Kick Members`, `Ban Members`, `Moderate Members`, `Manage Channels`, `Manage Roles`
7. Use the generated URL to invite the bot to your server

> **Role order matters.** In *Server Settings → Roles*, drag the bot's role **above** any role it should hand out (auto-role, shop roles, level rewards) and above members it should moderate.

---

### 2. Set up Supabase

1. Create a free project at [supabase.com](https://supabase.com) (no credit card needed)
2. Go to **SQL Editor** → **New query**, paste the following, and run it:

```sql
-- Core tables
create table warnings (
  id bigint generated always as identity primary key,
  guild_id bigint not null,
  user_id bigint not null,
  reason text not null,
  warned_by text not null,
  created_at timestamptz default now()
);

create table levels (
  guild_id bigint not null,
  user_id bigint not null,
  xp int default 0,
  level int default 0,
  primary key (guild_id, user_id)
);

create table economy (
  guild_id bigint not null,
  user_id bigint not null,
  coins bigint default 0,
  last_daily timestamptz,
  primary key (guild_id, user_id)
);
```

3. Then run the feature tables in `migrations/001_new_features.sql`.
4. Run `migrations/002_community_features.sql` for channel routing, verification, and AI quota storage.

5. Get the **Project URL** from **Settings → Data API** and the **service_role** key from **Settings → API Keys**. This standalone trusted bot uses the service-role key for its Supabase operations because its tables are protected by RLS. Store it only as a server-side secret. Never put it in website code, a public repository, or a client app. The bot no longer uses the anon key.

#### ⬆️ Upgrading an existing install
If you already ran the original tables, apply `migrations/001_new_features.sql` and then `migrations/002_community_features.sql` before deploying. Both migrations use re-runnable guards.

---

### 3. Get a Dedicated Groq API Key

1. Sign up at [console.groq.com](https://console.groq.com) (free, no credit card)
2. Go to **API Keys** → **Create API Key**
3. Create a key for the Discord bot; do not reuse the website's Groq key. Copy the `gsk_...` key.

---

### 4. Push to Codeberg

```bash
git init
git remote add origin https://codeberg.org/<your-username>/<your-repo>.git
git add .
git commit -m "Initial commit"
git push -u origin main
```

---

### 5. Add Secrets

Go to **Settings → Variables → Secrets** in your Codeberg repo and add:

| Name | Value |
|---|---|
| `DISCORD_TOKEN` | Your Discord bot token |
| `SUPABASE_URL` | Your Supabase project URL |
| `DISCORD_GROQ_API_KEY` | A dedicated Groq API key for this bot (`gsk_...`), separate from the website's key |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role key; private server-side credential used for all bot database reads and writes |

---

### 6. Deploy the Bot Process

The supplied archive did not include the `.forgejo/workflows/bot.yml` referenced by its original README. This repository therefore does not currently configure Forgejo Actions or another process host for the bot. Deploy `python bot.py` as a persistent separate service with the secrets above, or provide/configure your own hosting workflow. Do not rely on the website deployment to start this bot.

---

### 7. First-time server setup (optional)

```
/config logs #mod-log
/config welcome #welcome
/config autorole @Member
/config bot-channel #bot-chat
/config study-support #study-support
/config verify #verify @Member 5
/levelrole add 5 @Regular
/shopadd VIP 5000 @VIP A shiny role
```

---

## 🗂️ Project Structure

```
├── bot.py                        # Entry point: loads cogs, error handler, dynamic /help
├── db.py                         # Supabase client + async query helper
├── utils.py                      # Shared helpers: durations, settings cache, mod-log, hierarchy checks
├── requirements.txt              # Python dependencies
├── migrations/
│   ├── 001_new_features.sql      # Supabase SQL for reminders, settings, shop, level roles
│   └── 002_community_features.sql # Routing, verification, and daily AI quota
├── channel_policy.py             # General-command and study-forum channel restrictions
├── test_channel_policy.py        # Focused channel-routing tests
├── cogs/
│   ├── mod.py                    # Moderation slash commands
│   ├── admin.py                  # /config, welcome/goodbye, auto-role, event logging
│   ├── utility.py                # Utility commands + persistent reminders
│   ├── fun.py                    # Fun & game slash commands
│   ├── levels.py                 # XP levels, economy, shop, level roles (Supabase-backed)
│   └── ai.py                     # Study-support /ask command
```

---

## ⚙️ How Hosting Works

```
Hosting service starts `python bot.py` → bot connects to Discord
```

- Warnings, XP, levels, coins, settings, shop, reminders, verification state, and daily AI quota persist in **Supabase**
- A persistent process is recommended so member verification timeouts and reminders are handled promptly
- The bot needs the privileged **Server Members** and **Message Content** intents enabled in the Discord Developer Portal

---

## 📦 Dependencies

| Package | Purpose |
|---|---|
| `discord.py` | Discord bot framework |
| `aiohttp` | Async HTTP for weather, translate, trivia, jokes, pictures, dictionary |
| `supabase` | Persistent storage for XP, coins, warnings, reminders, settings, shop |
| `groq` | Groq API client for AI commands |
| `python-dotenv` | Load bot secrets from a local `.env` file |
| `audioop-lts` | Audio compatibility for newer Python versions |

All external APIs used are **free with no credit card required**.
