import discord
from discord.ext import commands
from discord import app_commands
import os
import logging
from dotenv import load_dotenv
from channel_policy import command_channel_allowed, command_channel_hint
from utils import get_settings

load_dotenv()

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
log = logging.getLogger(__name__)

COGS = ["cogs.mod", "cogs.admin", "cogs.utility", "cogs.fun", "cogs.levels", "cogs.ai"]

intents = discord.Intents.default()
intents.message_content = True
intents.members = True


class RoutedCommandTree(app_commands.CommandTree):
    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        if interaction.guild_id is None or interaction.command is None:
            if not interaction.response.is_done():
                await interaction.response.send_message(
                    "Commands are available only in the configured server channels.",
                    ephemeral=True,
                )
            return False

        command_name = interaction.command.qualified_name
        if command_name.startswith("config "):
            return True

        settings = await get_settings(interaction.guild_id)
        parent_channel_id = getattr(interaction.channel, "parent_id", None)
        if command_channel_allowed(
            command_name,
            interaction.channel_id,
            parent_channel_id,
            settings,
        ):
            return True

        if not interaction.response.is_done():
            await interaction.response.send_message(
                command_channel_hint(command_name, settings),
                ephemeral=True,
            )
        return False


bot = commands.Bot(
    command_prefix="!",
    intents=intents,
    tree_cls=RoutedCommandTree,
)


@bot.event
async def setup_hook():
    # Runs once per process (unlike on_ready, which also fires on every reconnect).
    for cog in COGS:
        try:
            await bot.load_extension(cog)
            log.info(f"Loaded cog: {cog}")
        except Exception as e:
            log.error(f"Failed to load {cog}: {e}")
    synced = await bot.tree.sync()
    log.info(f"Synced {len(synced)} slash command(s)")


@bot.event
async def on_ready():
    log.info(f"Logged in as {bot.user} (ID: {bot.user.id})")
    await bot.change_presence(
        activity=discord.Activity(
            type=discord.ActivityType.watching, name="over the server 👀"
        )
    )


@bot.tree.error
async def on_app_command_error(interaction: discord.Interaction, error: app_commands.AppCommandError):
    if isinstance(error, app_commands.MissingPermissions):
        msg = "❌ You don't have permission to use this command."
    elif isinstance(error, app_commands.BotMissingPermissions):
        missing = ", ".join(p.replace("_", " ").title() for p in error.missing_permissions)
        msg = f"❌ I'm missing permissions: **{missing}**."
    elif isinstance(error, app_commands.CommandOnCooldown):
        msg = f"⏳ Slow down! Try again in {error.retry_after:.0f}s."
    elif isinstance(error, app_commands.NoPrivateMessage):
        msg = "❌ This command can only be used in a server."
    else:
        name = interaction.command.qualified_name if interaction.command else "unknown"
        log.error(f"Error in /{name}", exc_info=error)
        msg = "❌ Something went wrong running that command."
    try:
        if interaction.response.is_done():
            await interaction.followup.send(msg, ephemeral=True)
        else:
            await interaction.response.send_message(msg, ephemeral=True)
    except discord.HTTPException:
        pass


@bot.tree.command(name="help", description="Show all available commands")
async def help_cmd(interaction: discord.Interaction):
    embed = discord.Embed(title=f"📖 {bot.user.name} Commands", color=0x5865F2)
    for cog in bot.cogs.values():
        cmds = cog.get_app_commands()
        if not cmds:
            continue
        names = []
        for c in sorted(cmds, key=lambda c: c.name):
            if isinstance(c, app_commands.Group):
                subs = "|".join(sorted(s.name for s in c.commands))
                names.append(f"`/{c.name} {subs}`")
            else:
                names.append(f"`/{c.name}`")
        embed.add_field(name=getattr(cog, "HELP_TITLE", cog.qualified_name), value=" ".join(names), inline=False)
    embed.set_footer(text=f"{bot.user.name} • Use /help to see this again")
    await interaction.response.send_message(embed=embed)


if __name__ == "__main__":
    token = os.environ.get("DISCORD_TOKEN")
    if not token:
        raise RuntimeError("DISCORD_TOKEN environment variable is not set.")
    bot.run(token, log_handler=None)
