import logging
from datetime import timedelta

import discord
from discord import app_commands
from discord.ext import commands, tasks

from db import get_service_client, query
from utils import get_settings, now_utc, parse_ts, role_error, send_modlog, update_settings

log = logging.getLogger(__name__)

DEFAULT_WELCOME = "Welcome to **{server}**, {user}! 🎉 You're member #{count}."
DEFAULT_GOODBYE = "**{name}** has left the server. 👋"
PLACEHOLDERS = "{user} {name} {server} {count}"


def render(template: str, member: discord.Member) -> str:
    """Fill placeholders. Plain replace (not str.format) so stray braces can't crash it."""
    return (
        template.replace("{user}", member.mention)
        .replace("{name}", member.display_name)
        .replace("{server}", member.guild.name)
        .replace("{count}", str(member.guild.member_count))
    )


class Admin(commands.Cog):
    """⚙️ Per-server configuration and event logging."""

    HELP_TITLE = "⚙️ Server Config"

    def __init__(self, bot):
        self.bot = bot

    async def cog_load(self):
        self.expire_unverified_members.start()

    async def cog_unload(self):
        self.expire_unverified_members.cancel()

    config = app_commands.Group(
        name="config",
        description="Configure the bot for this server",
        default_permissions=discord.Permissions(manage_guild=True),
        guild_only=True,
    )

    # ── /config ... ──────────────────────────────────────────────────────────
    @config.command(name="welcome", description="Set the welcome channel and (optionally) the message")
    @app_commands.describe(channel="Where to post welcome messages", message=f"Placeholders: {PLACEHOLDERS}")
    @app_commands.checks.has_permissions(manage_guild=True)
    async def config_welcome(self, interaction: discord.Interaction, channel: discord.TextChannel, message: str = None):
        if not channel.permissions_for(interaction.guild.me).send_messages:
            await interaction.response.send_message(f"❌ I can't send messages in {channel.mention}.", ephemeral=True)
            return
        settings = await get_settings(interaction.guild_id)
        text = message or settings.get("welcome_message") or DEFAULT_WELCOME
        await update_settings(interaction.guild_id, welcome_channel_id=channel.id, welcome_message=text)
        await interaction.response.send_message(
            f"✅ Welcome messages will be posted in {channel.mention}.\n**Message:** {text}", ephemeral=True
        )

    @config.command(name="goodbye", description="Post a message in the welcome channel when someone leaves")
    @app_commands.describe(message=f"Placeholders: {PLACEHOLDERS} (leave empty for the default)")
    @app_commands.checks.has_permissions(manage_guild=True)
    async def config_goodbye(self, interaction: discord.Interaction, message: str = None):
        settings = await get_settings(interaction.guild_id)
        if not settings.get("welcome_channel_id"):
            await interaction.response.send_message("❌ Set a welcome channel first with `/config welcome`.", ephemeral=True)
            return
        text = message or DEFAULT_GOODBYE
        await update_settings(interaction.guild_id, goodbye_message=text)
        await interaction.response.send_message(f"✅ Goodbye message set:\n{text}", ephemeral=True)

    @config.command(name="autorole", description="Give new members a role automatically")
    @app_commands.describe(role="Role to give to every new member")
    @app_commands.checks.has_permissions(manage_guild=True)
    async def config_autorole(self, interaction: discord.Interaction, role: discord.Role):
        if err := role_error(interaction.guild, interaction.user, role):
            await interaction.response.send_message(f"❌ {err}", ephemeral=True)
            return
        await update_settings(interaction.guild_id, autorole_id=role.id)
        await interaction.response.send_message(f"✅ New members will get {role.mention}.", ephemeral=True)

    @config.command(name="logs", description="Set the channel for the mod log and event log")
    @app_commands.describe(channel="Channel to post logs in")
    @app_commands.checks.has_permissions(manage_guild=True)
    async def config_logs(self, interaction: discord.Interaction, channel: discord.TextChannel):
        perms = channel.permissions_for(interaction.guild.me)
        if not (perms.send_messages and perms.embed_links):
            await interaction.response.send_message(f"❌ I need **Send Messages** and **Embed Links** in {channel.mention}.", ephemeral=True)
            return
        await update_settings(interaction.guild_id, log_channel_id=channel.id)
        await interaction.response.send_message(f"✅ Logs will be posted in {channel.mention}.", ephemeral=True)

    @config.command(name="bot-channel", description="Set where general bot commands can be used")
    @app_commands.describe(channel="The #bot-chat text channel")
    @app_commands.checks.has_permissions(manage_guild=True)
    async def config_bot_channel(self, interaction: discord.Interaction, channel: discord.TextChannel):
        await update_settings(interaction.guild_id, bot_commands_channel_id=channel.id)
        await interaction.response.send_message(
            f"✅ General bot commands are now limited to {channel.mention}.",
            ephemeral=True,
        )

    @config.command(name="study-support", description="Set the study-support forum for /ask")
    @app_commands.describe(channel="The study-support forum channel")
    @app_commands.checks.has_permissions(manage_guild=True)
    async def config_study_support(self, interaction: discord.Interaction, channel: discord.ForumChannel):
        await update_settings(interaction.guild_id, study_support_channel_id=channel.id)
        await interaction.response.send_message(
            f"✅ `/ask` is now limited to threads in {channel.mention}.",
            ephemeral=True,
        )

    @config.command(name="verify", description="Set the #verify channel, verified role, and timeout")
    @app_commands.describe(
        channel="The #verify text channel",
        role="The role members receive after accepting",
        timeout_minutes="Minutes allowed to type accept (1-60)",
    )
    @app_commands.checks.has_permissions(manage_guild=True)
    async def config_verify(
        self,
        interaction: discord.Interaction,
        channel: discord.TextChannel,
        role: discord.Role,
        timeout_minutes: app_commands.Range[int, 1, 60] = 5,
    ):
        if err := role_error(interaction.guild, interaction.user, role):
            await interaction.response.send_message(f"❌ {err}", ephemeral=True)
            return
        bot_permissions = interaction.guild.me.guild_permissions
        if not (bot_permissions.manage_roles and bot_permissions.kick_members):
            await interaction.response.send_message(
                "❌ I need **Manage Roles** and **Kick Members** server permissions for verification.",
                ephemeral=True,
            )
            return
        channel_permissions = channel.permissions_for(interaction.guild.me)
        if not (channel_permissions.view_channel and channel_permissions.send_messages):
            await interaction.response.send_message(
                f"❌ I need **View Channel** and **Send Messages** in {channel.mention}.",
                ephemeral=True,
            )
            return
        await update_settings(
            interaction.guild_id,
            verify_channel_id=channel.id,
            verified_role_id=role.id,
            verify_timeout_minutes=timeout_minutes,
        )
        await interaction.response.send_message(
            f"✅ New members must type `accept` in {channel.mention} within "
            f"{timeout_minutes} minutes to receive {role.mention}.",
            ephemeral=True,
        )

    @config.command(name="view", description="Show this server's current settings")
    @app_commands.checks.has_permissions(manage_guild=True)
    async def config_view(self, interaction: discord.Interaction):
        s = await get_settings(interaction.guild_id)
        embed = discord.Embed(title=f"⚙️ Settings — {interaction.guild.name}", color=0x5865F2)
        embed.add_field(name="👋 Welcome channel", value=f"<#{s['welcome_channel_id']}>" if s.get("welcome_channel_id") else "Not set", inline=True)
        embed.add_field(name="🎭 Auto-role", value=f"<@&{s['autorole_id']}>" if s.get("autorole_id") else "Not set", inline=True)
        embed.add_field(name="📜 Log channel", value=f"<#{s['log_channel_id']}>" if s.get("log_channel_id") else "Not set", inline=True)
        embed.add_field(name="🤖 Bot command channel", value=f"<#{s['bot_commands_channel_id']}>" if s.get("bot_commands_channel_id") else "Not set", inline=True)
        embed.add_field(name="📚 Study-support forum", value=f"<#{s['study_support_channel_id']}>" if s.get("study_support_channel_id") else "Not set", inline=True)
        embed.add_field(
            name="✅ Verification",
            value=(
                f"<#{s['verify_channel_id']}> → <@&{s['verified_role_id']}> "
                f"({s.get('verify_timeout_minutes') or 5} min)"
                if s.get("verify_channel_id") and s.get("verified_role_id")
                else "Not set"
            ),
            inline=True,
        )
        embed.add_field(name="💬 Welcome message", value=s.get("welcome_message") or "—", inline=False)
        embed.add_field(name="🚪 Goodbye message", value=s.get("goodbye_message") or "Off", inline=False)
        await interaction.response.send_message(embed=embed, ephemeral=True)

    @config.command(name="clear", description="Turn off one of the server settings")
    @app_commands.describe(setting="Which setting to clear")
    @app_commands.choices(setting=[
        app_commands.Choice(name="Welcome messages", value="welcome"),
        app_commands.Choice(name="Goodbye messages", value="goodbye"),
        app_commands.Choice(name="Auto-role", value="autorole"),
        app_commands.Choice(name="Log channel", value="logs"),
        app_commands.Choice(name="Bot command channel", value="bot-channel"),
        app_commands.Choice(name="Study-support forum", value="study-support"),
        app_commands.Choice(name="Verification", value="verify"),
    ])
    @app_commands.checks.has_permissions(manage_guild=True)
    async def config_clear(self, interaction: discord.Interaction, setting: app_commands.Choice[str]):
        columns = {
            "welcome": {"welcome_channel_id": None, "welcome_message": None, "goodbye_message": None},
            "goodbye": {"goodbye_message": None},
            "autorole": {"autorole_id": None},
            "logs": {"log_channel_id": None},
            "bot-channel": {"bot_commands_channel_id": None},
            "study-support": {"study_support_channel_id": None},
            "verify": {
                "verify_channel_id": None,
                "verified_role_id": None,
                "verify_timeout_minutes": None,
            },
        }[setting.value]
        await update_settings(interaction.guild_id, **columns)
        if setting.value == "verify":
            await query(
                get_service_client().table("pending_verifications")
                .delete()
                .eq("guild_id", interaction.guild_id)
            )
        await interaction.response.send_message(f"✅ Cleared **{setting.name}**.", ephemeral=True)

    # ── Events ───────────────────────────────────────────────────────────────
    async def _send_welcome(self, member: discord.Member, settings: dict):
        if not settings.get("welcome_channel_id") or not settings.get("welcome_message"):
            return
        channel = member.guild.get_channel(settings["welcome_channel_id"])
        if channel:
            try:
                await channel.send(
                    render(settings["welcome_message"], member),
                    allowed_mentions=discord.AllowedMentions(users=[member]),
                )
            except (discord.Forbidden, discord.HTTPException):
                log.warning("Welcome message failed in guild %s.", member.guild.id)

    async def _start_verification(self, member: discord.Member, settings: dict):
        channel = member.guild.get_channel(settings["verify_channel_id"])
        role = member.guild.get_role(settings["verified_role_id"])
        if channel is None or role is None:
            log.error("Verification channel or role is missing in guild %s.", member.guild.id)
            return

        timeout_minutes = settings.get("verify_timeout_minutes") or 5
        expires_at = now_utc() + timedelta(minutes=timeout_minutes)
        try:
            await query(
                get_service_client().table("pending_verifications").upsert(
                    {
                        "guild_id": member.guild.id,
                        "user_id": member.id,
                        "expires_at": expires_at.isoformat(),
                    }
                )
            )
            await channel.send(
                f"Welcome {member.mention}! To join, type `accept` in this channel "
                f"within {timeout_minutes} minutes. Any other message will remove you "
                "from the server; members who do not respond are removed when the time expires.",
                allowed_mentions=discord.AllowedMentions(users=[member]),
            )
        except Exception:
            log.exception("Could not start member verification in guild %s.", member.guild.id)
            try:
                await query(
                    get_service_client().table("pending_verifications")
                    .delete()
                    .eq("guild_id", member.guild.id)
                    .eq("user_id", member.id)
                )
            except Exception:
                log.exception("Could not clear failed verification in guild %s.", member.guild.id)

    @commands.Cog.listener()
    async def on_message(self, message: discord.Message):
        if not message.guild or message.author.bot:
            return

        settings = await get_settings(message.guild.id)
        if (
            not settings.get("verify_channel_id")
            or message.channel.id != settings["verify_channel_id"]
            or not settings.get("verified_role_id")
        ):
            return

        try:
            result = await query(
                get_service_client().table("pending_verifications")
                .select("expires_at")
                .eq("guild_id", message.guild.id)
                .eq("user_id", message.author.id)
                .limit(1)
            )
        except Exception:
            log.exception("Could not check member verification in guild %s.", message.guild.id)
            return
        if not result.data:
            return

        member = message.author
        if not isinstance(member, discord.Member):
            return
        expires_at = parse_ts(result.data[0]["expires_at"])
        accepted = message.content.strip().casefold() == "accept"
        if not accepted or now_utc() >= expires_at:
            reason = (
                "Member did not type accept during server verification"
                if not accepted
                else "Member did not complete server verification in time"
            )
            try:
                await member.kick(reason=reason)
            except (discord.Forbidden, discord.HTTPException):
                log.exception("Could not remove an unverified member from guild %s.", message.guild.id)
                return
            try:
                await query(
                    get_service_client().table("pending_verifications")
                    .delete()
                    .eq("guild_id", message.guild.id)
                    .eq("user_id", member.id)
                )
            except Exception:
                log.exception("Could not clear kicked verification in guild %s.", message.guild.id)
            return

        role = message.guild.get_role(settings["verified_role_id"])
        if role is None:
            log.error("Configured verification role is missing in guild %s.", message.guild.id)
            return

        role_ids = {role.id}
        autorole_id = settings.get("autorole_id")
        if autorole_id:
            role_ids.add(autorole_id)
        roles = [message.guild.get_role(role_id) for role_id in role_ids]
        roles = [configured_role for configured_role in roles if configured_role]
        try:
            await member.add_roles(*roles, reason="Member completed server verification")
        except (discord.Forbidden, discord.HTTPException):
            log.exception("Could not assign verified roles in guild %s.", message.guild.id)
            return

        try:
            await query(
                get_service_client().table("pending_verifications")
                .delete()
                .eq("guild_id", message.guild.id)
                .eq("user_id", member.id)
            )
        except Exception:
            log.exception("Could not clear completed verification in guild %s.", message.guild.id)

        await message.channel.send(
            f"✅ {member.mention}, you're verified. Welcome!",
            allowed_mentions=discord.AllowedMentions.none(),
        )
        await self._send_welcome(member, settings)

    @tasks.loop(seconds=30)
    async def expire_unverified_members(self):
        try:
            result = await query(
                get_service_client().table("pending_verifications")
                .select("*")
                .lte("expires_at", now_utc().isoformat())
                .order("expires_at")
                .limit(100)
            )
        except Exception:
            log.exception("Could not check expired member verifications.")
            return

        for pending in result.data:
            guild = self.bot.get_guild(pending["guild_id"])
            if guild is None:
                continue
            settings = await get_settings(guild.id)
            if not settings.get("verify_channel_id") or not settings.get("verified_role_id"):
                continue

            try:
                try:
                    member = guild.get_member(pending["user_id"]) or await guild.fetch_member(pending["user_id"])
                except discord.NotFound:
                    member = None

                verified_role = guild.get_role(settings["verified_role_id"])
                if verified_role is None:
                    log.error("Configured verification role is missing in guild %s.", guild.id)
                    continue
                if member is None or verified_role in member.roles:
                    await query(
                        get_service_client().table("pending_verifications")
                        .delete()
                        .eq("guild_id", guild.id)
                        .eq("user_id", pending["user_id"])
                    )
                    continue

                await member.kick(reason="Did not complete server verification in time")
                await query(
                    get_service_client().table("pending_verifications")
                    .delete()
                    .eq("guild_id", guild.id)
                    .eq("user_id", pending["user_id"])
                )
            except Exception:
                log.exception("Could not process expired verification in guild %s.", guild.id)

    @expire_unverified_members.before_loop
    async def _before_expiring_unverified_members(self):
        await self.bot.wait_until_ready()

    @commands.Cog.listener()
    async def on_member_join(self, member: discord.Member):
        s = await get_settings(member.guild.id)

        if not member.bot and s.get("verify_channel_id") and s.get("verified_role_id"):
            await self._start_verification(member, s)
            embed = discord.Embed(title="📥 Member Joined", color=discord.Color.green(), timestamp=discord.utils.utcnow())
            embed.add_field(name="Member", value=f"{member.mention} (`{member.id}`)", inline=True)
            embed.add_field(name="Account created", value=discord.utils.format_dt(member.created_at, "R"), inline=True)
            embed.set_thumbnail(url=member.display_avatar.url)
            await send_modlog(member.guild, embed)
            return

        if s.get("autorole_id") and not member.bot:
            role = member.guild.get_role(s["autorole_id"])
            if role:
                try:
                    await member.add_roles(role, reason="Auto-role")
                except (discord.Forbidden, discord.HTTPException) as e:
                    log.warning("Auto-role failed in %s: %s", member.guild.id, e)

        if s.get("welcome_channel_id") and s.get("welcome_message") and not member.bot:
            await self._send_welcome(member, s)

        embed = discord.Embed(title="📥 Member Joined", color=discord.Color.green(), timestamp=discord.utils.utcnow())
        embed.add_field(name="Member", value=f"{member.mention} (`{member.id}`)", inline=True)
        embed.add_field(name="Account created", value=discord.utils.format_dt(member.created_at, "R"), inline=True)
        embed.set_thumbnail(url=member.display_avatar.url)
        await send_modlog(member.guild, embed)

    @commands.Cog.listener()
    async def on_member_remove(self, member: discord.Member):
        s = await get_settings(member.guild.id)

        if s.get("welcome_channel_id") and s.get("goodbye_message") and not member.bot:
            channel = member.guild.get_channel(s["welcome_channel_id"])
            if channel:
                try:
                    await channel.send(
                        render(s["goodbye_message"], member),
                        allowed_mentions=discord.AllowedMentions.none(),
                    )
                except (discord.Forbidden, discord.HTTPException):
                    pass

        embed = discord.Embed(title="📤 Member Left", color=discord.Color.red(), timestamp=discord.utils.utcnow())
        embed.add_field(name="Member", value=f"{member} (`{member.id}`)", inline=True)
        embed.set_thumbnail(url=member.display_avatar.url)
        await send_modlog(member.guild, embed)

    @commands.Cog.listener()
    async def on_message_delete(self, message: discord.Message):
        if not message.guild or message.author.bot:
            return
        embed = discord.Embed(title="🗑️ Message Deleted", color=discord.Color.dark_red(), timestamp=discord.utils.utcnow())
        embed.add_field(name="Author", value=f"{message.author.mention} (`{message.author.id}`)", inline=True)
        embed.add_field(name="Channel", value=message.channel.mention, inline=True)
        embed.add_field(name="Content", value=(message.content or "*empty or attachment only*")[:1000], inline=False)
        await send_modlog(message.guild, embed)

    @commands.Cog.listener()
    async def on_message_edit(self, before: discord.Message, after: discord.Message):
        if not after.guild or after.author.bot or before.content == after.content:
            return
        embed = discord.Embed(title="✏️ Message Edited", color=discord.Color.gold(), timestamp=discord.utils.utcnow(), url=after.jump_url)
        embed.add_field(name="Author", value=f"{after.author.mention} (`{after.author.id}`)", inline=True)
        embed.add_field(name="Channel", value=after.channel.mention, inline=True)
        embed.add_field(name="Before", value=(before.content or "*unknown*")[:1000], inline=False)
        embed.add_field(name="After", value=(after.content or "*empty*")[:1000], inline=False)
        await send_modlog(after.guild, embed)


async def setup(bot):
    await bot.add_cog(Admin(bot))
