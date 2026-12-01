import discord
from discord import app_commands
from discord.ext import commands
from datetime import timedelta

from db import get_service_client, query
from utils import (
    audit_reason,
    format_duration,
    hierarchy_error,
    parse_duration,
    send_modlog,
)

MAX_TIMEOUT_SECS = 28 * 86400  # Discord's hard limit


def _modlog_embed(title: str, color, interaction: discord.Interaction, target=None, reason=None, extra=None):
    embed = discord.Embed(title=title, color=color, timestamp=discord.utils.utcnow())
    if target is not None:
        embed.add_field(name="Target", value=f"{target} (`{target.id}`)", inline=True)
    embed.add_field(name="Moderator", value=interaction.user.mention, inline=True)
    if extra:
        embed.add_field(name=extra[0], value=extra[1], inline=True)
    if reason:
        embed.add_field(name="Reason", value=reason[:1000], inline=False)
    return embed


class Mod(commands.Cog):
    """🛡️ Moderation commands."""

    HELP_TITLE = "🛡️ Moderation"

    def __init__(self, bot):
        self.bot = bot

    # ── Kick / ban / unban ───────────────────────────────────────────────────
    @app_commands.command(name="kick", description="Kick a member from the server")
    @app_commands.describe(member="Member to kick", reason="Reason for kick")
    @app_commands.default_permissions(kick_members=True)
    @app_commands.checks.has_permissions(kick_members=True)
    @app_commands.guild_only()
    async def kick(self, interaction: discord.Interaction, member: discord.Member, reason: str = "No reason provided"):
        if err := hierarchy_error(interaction, member):
            await interaction.response.send_message(f"❌ {err}", ephemeral=True)
            return
        try:
            await member.kick(reason=audit_reason(interaction, reason))
        except discord.Forbidden:
            await interaction.response.send_message("❌ I don't have permission to kick that member.", ephemeral=True)
            return
        embed = discord.Embed(
            title="👢 Member Kicked",
            color=discord.Color.orange(),
            description=f"**{member}** has been kicked.\n**Reason:** {reason}",
        )
        await interaction.response.send_message(embed=embed)
        await send_modlog(interaction.guild, _modlog_embed("👢 Member Kicked", discord.Color.orange(), interaction, member, reason))

    @app_commands.command(name="ban", description="Ban a member from the server")
    @app_commands.describe(member="Member to ban", reason="Reason for ban")
    @app_commands.default_permissions(ban_members=True)
    @app_commands.checks.has_permissions(ban_members=True)
    @app_commands.guild_only()
    async def ban(self, interaction: discord.Interaction, member: discord.Member, reason: str = "No reason provided"):
        if err := hierarchy_error(interaction, member):
            await interaction.response.send_message(f"❌ {err}", ephemeral=True)
            return
        try:
            await member.ban(reason=audit_reason(interaction, reason))
        except discord.Forbidden:
            await interaction.response.send_message("❌ I don't have permission to ban that member.", ephemeral=True)
            return
        embed = discord.Embed(
            title="🔨 Member Banned",
            color=discord.Color.red(),
            description=f"**{member}** has been banned.\n**Reason:** {reason}",
        )
        await interaction.response.send_message(embed=embed)
        await send_modlog(interaction.guild, _modlog_embed("🔨 Member Banned", discord.Color.red(), interaction, member, reason))

    @app_commands.command(name="unban", description="Unban a user by their username or ID")
    @app_commands.describe(user="Username (e.g. User#1234) or user ID")
    @app_commands.default_permissions(ban_members=True)
    @app_commands.checks.has_permissions(ban_members=True)
    @app_commands.guild_only()
    async def unban(self, interaction: discord.Interaction, user: str):
        banned = [entry async for entry in interaction.guild.bans()]
        for entry in banned:
            if str(entry.user) == user or str(entry.user.id) == user:
                await interaction.guild.unban(entry.user, reason=audit_reason(interaction, "Unban"))
                await interaction.response.send_message(f"✅ **{entry.user}** has been unbanned.")
                await send_modlog(interaction.guild, _modlog_embed("✅ Member Unbanned", discord.Color.green(), interaction, entry.user))
                return
        await interaction.response.send_message("❌ User not found in ban list.", ephemeral=True)

    # ── Timeouts ─────────────────────────────────────────────────────────────
    @app_commands.command(name="timeout", description="Temporarily mute a member (e.g. 10m, 2h, 1d)")
    @app_commands.describe(member="Member to time out", duration="How long, e.g. 10m, 2h, 1d, 1h30m (max 28d)", reason="Reason")
    @app_commands.default_permissions(moderate_members=True)
    @app_commands.checks.has_permissions(moderate_members=True)
    @app_commands.guild_only()
    async def timeout(self, interaction: discord.Interaction, member: discord.Member, duration: str, reason: str = "No reason provided"):
        if err := hierarchy_error(interaction, member):
            await interaction.response.send_message(f"❌ {err}", ephemeral=True)
            return
        try:
            seconds = parse_duration(duration)
        except ValueError:
            await interaction.response.send_message("❌ Invalid duration. Use e.g. `10m`, `2h`, `1d`, `1h30m`.", ephemeral=True)
            return
        if not 0 < seconds <= MAX_TIMEOUT_SECS:
            await interaction.response.send_message("❌ Duration must be between 1 second and 28 days.", ephemeral=True)
            return
        try:
            await member.timeout(timedelta(seconds=seconds), reason=audit_reason(interaction, reason))
        except discord.Forbidden:
            await interaction.response.send_message("❌ I don't have permission to time out that member.", ephemeral=True)
            return
        pretty = format_duration(seconds)
        embed = discord.Embed(
            title="🔇 Member Timed Out",
            color=discord.Color.dark_orange(),
            description=f"**{member}** is timed out for **{pretty}**.\n**Reason:** {reason}",
        )
        await interaction.response.send_message(embed=embed)
        await send_modlog(interaction.guild, _modlog_embed("🔇 Member Timed Out", discord.Color.dark_orange(), interaction, member, reason, ("Duration", pretty)))

    @app_commands.command(name="untimeout", description="Remove a member's timeout")
    @app_commands.describe(member="Member to un-timeout")
    @app_commands.default_permissions(moderate_members=True)
    @app_commands.checks.has_permissions(moderate_members=True)
    @app_commands.guild_only()
    async def untimeout(self, interaction: discord.Interaction, member: discord.Member):
        if not member.is_timed_out():
            await interaction.response.send_message(f"❌ **{member}** isn't timed out.", ephemeral=True)
            return
        try:
            await member.timeout(None, reason=audit_reason(interaction, "Timeout removed"))
        except discord.Forbidden:
            await interaction.response.send_message("❌ I don't have permission to do that.", ephemeral=True)
            return
        await interaction.response.send_message(f"🔊 Removed the timeout from **{member}**.")
        await send_modlog(interaction.guild, _modlog_embed("🔊 Timeout Removed", discord.Color.green(), interaction, member))

    # ── Warnings ─────────────────────────────────────────────────────────────
    @app_commands.command(name="warn", description="Warn a member")
    @app_commands.describe(member="Member to warn", reason="Reason for warning")
    @app_commands.default_permissions(manage_messages=True)
    @app_commands.checks.has_permissions(manage_messages=True)
    async def warn(self, interaction: discord.Interaction, member: discord.Member, reason: str = "No reason provided"):
        await interaction.response.defer()
        db = get_service_client()
        await query(
            db.table("warnings").insert({
                "guild_id": interaction.guild_id,
                "user_id": member.id,
                "reason": reason,
                "warned_by": str(interaction.user),
            })
        )
        result = await query(
            db.table("warnings")
            .select("id")
            .eq("guild_id", interaction.guild_id)
            .eq("user_id", member.id)
        )
        count = len(result.data)
        embed = discord.Embed(
            title="⚠️ Member Warned",
            color=discord.Color.yellow(),
            description=f"**{member}** has been warned.\n**Reason:** {reason}\n**Total warnings:** {count}",
        )
        await interaction.followup.send(embed=embed)
        await send_modlog(interaction.guild, _modlog_embed("⚠️ Member Warned", discord.Color.yellow(), interaction, member, reason, ("Total warnings", str(count))))
        try:
            await member.send(f"⚠️ You were warned in **{interaction.guild.name}** for: {reason}")
        except discord.Forbidden:
            pass

    @app_commands.command(name="warnings", description="View warnings for a member")
    @app_commands.describe(member="Member to check")
    async def warnings(self, interaction: discord.Interaction, member: discord.Member):
        await interaction.response.defer()
        db = get_service_client()
        result = await query(
            db.table("warnings")
            .select("*")
            .eq("guild_id", interaction.guild_id)
            .eq("user_id", member.id)
            .order("created_at")
        )
        warns = result.data
        if not warns:
            await interaction.followup.send(f"✅ **{member}** has no warnings.")
            return
        embed = discord.Embed(title=f"⚠️ Warnings for {member}", color=discord.Color.yellow())
        for i, w in enumerate(warns[:25], 1):  # Discord caps embeds at 25 fields
            ts = w.get("created_at", "")[:10]
            embed.add_field(
                name=f"Warning #{i} — {ts}",
                value=f"**Reason:** {w['reason']}\n**By:** {w['warned_by']}",
                inline=False,
            )
        if len(warns) > 25:
            embed.set_footer(text=f"Showing the first 25 of {len(warns)} warnings")
        await interaction.followup.send(embed=embed)

    @app_commands.command(name="clearwarns", description="Clear all warnings for a member")
    @app_commands.describe(member="Member to clear warnings for")
    @app_commands.default_permissions(manage_messages=True)
    @app_commands.checks.has_permissions(manage_messages=True)
    async def clearwarns(self, interaction: discord.Interaction, member: discord.Member):
        await interaction.response.defer()
        db = get_service_client()
        await query(
            db.table("warnings")
            .delete()
            .eq("guild_id", interaction.guild_id)
            .eq("user_id", member.id)
        )
        await interaction.followup.send(f"✅ Cleared all warnings for **{member}**.")
        await send_modlog(interaction.guild, _modlog_embed("🧹 Warnings Cleared", discord.Color.green(), interaction, member))

    # ── Channel tools ────────────────────────────────────────────────────────
    @app_commands.command(name="purge", description="Delete a number of messages (1–100)")
    @app_commands.describe(amount="Number of messages to delete")
    @app_commands.default_permissions(manage_messages=True)
    @app_commands.checks.has_permissions(manage_messages=True)
    async def purge(self, interaction: discord.Interaction, amount: app_commands.Range[int, 1, 100]):
        await interaction.response.defer(ephemeral=True)
        await interaction.channel.purge(limit=amount)
        await interaction.followup.send(f"🗑️ Deleted **{amount}** messages.", ephemeral=True)
        if interaction.guild:
            await send_modlog(
                interaction.guild,
                _modlog_embed("🗑️ Messages Purged", discord.Color.light_grey(), interaction, extra=("Amount", f"{amount} in {interaction.channel.mention}")),
            )

    @app_commands.command(name="slowmode", description="Set a channel's slowmode (0 turns it off)")
    @app_commands.describe(seconds="Seconds between messages (0–21600)", channel="Channel (defaults to this one)")
    @app_commands.default_permissions(manage_channels=True)
    @app_commands.checks.has_permissions(manage_channels=True)
    @app_commands.guild_only()
    async def slowmode(self, interaction: discord.Interaction, seconds: app_commands.Range[int, 0, 21600], channel: discord.TextChannel = None):
        channel = channel or interaction.channel
        if not isinstance(channel, discord.TextChannel):
            await interaction.response.send_message("❌ Slowmode can only be set on text channels.", ephemeral=True)
            return
        try:
            await channel.edit(slowmode_delay=seconds, reason=audit_reason(interaction, "Slowmode"))
        except discord.Forbidden:
            await interaction.response.send_message("❌ I need the **Manage Channels** permission there.", ephemeral=True)
            return
        if seconds == 0:
            await interaction.response.send_message(f"🐇 Slowmode disabled in {channel.mention}.")
        else:
            await interaction.response.send_message(f"🐢 Slowmode in {channel.mention} set to **{format_duration(seconds)}**.")

    @app_commands.command(name="lock", description="Stop @everyone from sending messages in a channel")
    @app_commands.describe(channel="Channel to lock (defaults to this one)", reason="Reason")
    @app_commands.default_permissions(manage_channels=True)
    @app_commands.checks.has_permissions(manage_channels=True)
    @app_commands.guild_only()
    async def lock(self, interaction: discord.Interaction, channel: discord.TextChannel = None, reason: str = "No reason provided"):
        await self._set_lock(interaction, channel, False, reason)

    @app_commands.command(name="unlock", description="Let @everyone send messages in a channel again")
    @app_commands.describe(channel="Channel to unlock (defaults to this one)")
    @app_commands.default_permissions(manage_channels=True)
    @app_commands.checks.has_permissions(manage_channels=True)
    @app_commands.guild_only()
    async def unlock(self, interaction: discord.Interaction, channel: discord.TextChannel = None):
        await self._set_lock(interaction, channel, None, "Channel unlocked")

    async def _set_lock(self, interaction, channel, send_messages, reason):
        channel = channel or interaction.channel
        if not isinstance(channel, discord.TextChannel):
            await interaction.response.send_message("❌ That only works on text channels.", ephemeral=True)
            return
        everyone = interaction.guild.default_role
        overwrite = channel.overwrites_for(everyone)
        overwrite.send_messages = send_messages
        try:
            await channel.set_permissions(everyone, overwrite=overwrite, reason=audit_reason(interaction, reason))
        except discord.Forbidden:
            await interaction.response.send_message("❌ I need **Manage Channels** and **Manage Roles** to change channel permissions.", ephemeral=True)
            return
        locking = send_messages is False
        await interaction.response.send_message(
            f"🔒 {channel.mention} is now locked. Reason: {reason}" if locking else f"🔓 {channel.mention} is now unlocked."
        )
        await send_modlog(
            interaction.guild,
            _modlog_embed("🔒 Channel Locked" if locking else "🔓 Channel Unlocked", discord.Color.dark_grey(), interaction, reason=reason if locking else None, extra=("Channel", channel.mention)),
        )


async def setup(bot):
    await bot.add_cog(Mod(bot))
