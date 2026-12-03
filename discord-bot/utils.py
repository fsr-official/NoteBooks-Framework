"""Shared helpers used by several cogs."""
import logging
import re
import time
from datetime import datetime, timezone

import discord

from db import get_service_client, query

log = logging.getLogger(__name__)

# ── Durations ────────────────────────────────────────────────────────────────
_UNITS = {"s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800}
_DURATION_PART = re.compile(r"(\d+)([smhdw])")


def parse_duration(text: str) -> int:
    """'90s', '10m', '2h', '1d', '1h30m' -> seconds. Raises ValueError if invalid."""
    text = text.strip().lower().replace(" ", "")
    if not re.fullmatch(r"(?:\d+[smhdw])+", text):
        raise ValueError("invalid duration")
    return sum(int(n) * _UNITS[u] for n, u in _DURATION_PART.findall(text))


def format_duration(seconds: int) -> str:
    seconds = int(seconds)
    if seconds <= 0:
        return "0s"
    parts = []
    for label, size in (("d", 86400), ("h", 3600), ("m", 60), ("s", 1)):
        value, seconds = divmod(seconds, size)
        if value:
            parts.append(f"{value}{label}")
    return " ".join(parts)


# ── Timestamps (Supabase timestamptz <-> datetime) ───────────────────────────
def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def parse_ts(value: str) -> datetime:
    """Parse a Postgres timestamptz string into an aware datetime."""
    value = value.replace("Z", "+00:00")
    # Postgres trims trailing zeros from fractions; normalise to 6 digits.
    value = re.sub(r"\.(\d+)", lambda m: "." + m.group(1)[:6].ljust(6, "0"), value)
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def cooldown_remaining(last: str | None, seconds: int) -> int:
    """Seconds left on a cooldown that started at `last` (0 if ready)."""
    if not last:
        return 0
    elapsed = (now_utc() - parse_ts(last)).total_seconds()
    return max(0, int(seconds - elapsed))


# ── Per-guild settings (table: guild_settings) ───────────────────────────────
_SETTINGS_TTL = 60  # seconds
_settings_cache: dict[int, tuple[float, dict]] = {}


async def get_settings(guild_id: int) -> dict:
    """Cached settings row for a guild. Never raises; returns defaults on error."""
    cached = _settings_cache.get(guild_id)
    if cached and time.monotonic() - cached[0] < _SETTINGS_TTL:
        return cached[1]
    try:
        result = await query(
            get_service_client().table("guild_settings").select("*").eq("guild_id", guild_id)
        )
        data = result.data[0] if result.data else {"guild_id": guild_id}
    except Exception as e:  # table missing, network blip, ...
        log.warning("Could not load guild_settings for %s: %s", guild_id, e)
        data = {"guild_id": guild_id}
    _settings_cache[guild_id] = (time.monotonic(), data)
    return data


async def update_settings(guild_id: int, **fields) -> dict:
    """Upsert only the given columns (pass None to clear one)."""
    await query(get_service_client().table("guild_settings").upsert({"guild_id": guild_id, **fields}))
    current = dict(await get_settings(guild_id))
    current.update(fields)
    _settings_cache[guild_id] = (time.monotonic(), current)
    return current


# ── Mod log ──────────────────────────────────────────────────────────────────
async def send_modlog(guild: discord.Guild, embed: discord.Embed) -> None:
    """Post an embed to the configured log channel, if any. Never raises."""
    settings = await get_settings(guild.id)
    channel_id = settings.get("log_channel_id")
    if not channel_id:
        return
    channel = guild.get_channel(channel_id)
    if channel is None:
        return
    try:
        await channel.send(embed=embed)
    except (discord.Forbidden, discord.HTTPException):
        pass


def audit_reason(interaction: discord.Interaction, reason: str) -> str:
    return f"{interaction.user} ({interaction.user.id}): {reason}"[:512]


# ── Permission / hierarchy checks ────────────────────────────────────────────
def hierarchy_error(interaction: discord.Interaction, target: discord.Member) -> str | None:
    """Why the invoker can't moderate `target` (None if it's fine)."""
    guild, actor = interaction.guild, interaction.user
    if target.id == actor.id:
        return "You can't do that to yourself."
    if target.id == guild.me.id:
        return "I can't do that to myself."
    if target.id == guild.owner_id:
        return "You can't do that to the server owner."
    if actor.id != guild.owner_id and target.top_role >= actor.top_role:
        return "That member's highest role is equal to or above yours."
    if target.top_role >= guild.me.top_role:
        return "That member's highest role is equal to or above mine."
    return None


def role_error(guild: discord.Guild, actor: discord.Member, role: discord.Role) -> str | None:
    """Why `role` can't be handed out by the bot / chosen by `actor` (None if fine)."""
    if role.is_default():
        return "You can't use @everyone here."
    if role.managed:
        return "That role is managed by an integration and can't be assigned."
    if role >= guild.me.top_role:
        return "That role is above my highest role. Move my role higher in Server Settings → Roles."
    if actor.id != guild.owner_id and role >= actor.top_role:
        return "That role is equal to or above your highest role."
    return None
