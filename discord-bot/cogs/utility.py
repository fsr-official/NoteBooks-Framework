import ast
import logging
import operator as op
import random
from datetime import timedelta
from urllib.parse import quote

import aiohttp
import discord
from discord import app_commands
from discord.ext import commands, tasks

from db import get_service_client, query
from utils import now_utc, parse_duration, parse_ts

log = logging.getLogger(__name__)

MAX_REMINDERS_PER_USER = 10
MAX_REMINDER_SECS = 30 * 86400
HTTP_TIMEOUT = aiohttp.ClientTimeout(total=10)

# ── Safe calculator ──────────────────────────────────────────────────────────
_BIN_OPS = {
    ast.Add: op.add, ast.Sub: op.sub, ast.Mult: op.mul,
    ast.Div: op.truediv, ast.FloorDiv: op.floordiv, ast.Mod: op.mod, ast.Pow: op.pow,
}
_UNARY_OPS = {ast.UAdd: op.pos, ast.USub: op.neg}


def safe_eval(expression: str):
    """Evaluate plain arithmetic only (no names, calls or attributes)."""
    expression = expression.strip().replace("^", "**").replace(",", "")
    if not expression or len(expression) > 200:
        raise ValueError("Expression is empty or too long.")

    def ev(node):
        if isinstance(node, ast.Expression):
            return ev(node.body)
        if isinstance(node, ast.Constant) and type(node.value) in (int, float):
            return node.value
        if isinstance(node, ast.UnaryOp) and type(node.op) in _UNARY_OPS:
            return _UNARY_OPS[type(node.op)](ev(node.operand))
        if isinstance(node, ast.BinOp) and type(node.op) in _BIN_OPS:
            left, right = ev(node.left), ev(node.right)
            if isinstance(node.op, ast.Pow):
                if abs(right) > 1000:
                    raise ValueError("Exponent too large.")
                if isinstance(left, int) and isinstance(right, int) and right > 0 and left.bit_length() * right > 20000:
                    raise ValueError("Result would be too large.")
            return _BIN_OPS[type(node.op)](left, right)
        raise ValueError("Only numbers and + - * / // % ** ( ) are allowed.")

    try:
        return ev(ast.parse(expression, mode="eval"))
    except SyntaxError:
        raise ValueError("That doesn't look like a valid expression.")
    except OverflowError:
        raise ValueError("Result is too large.")


def format_number(value) -> str:
    if isinstance(value, int):
        return f"{value:,}"
    if value == int(value) and abs(value) < 1e15:
        return f"{int(value):,}"
    return f"{value:,.10g}"


class Utility(commands.Cog):
    """🔧 Utility commands."""

    HELP_TITLE = "🔧 Utility"

    def __init__(self, bot):
        self.bot = bot

    async def cog_load(self):
        self.check_reminders.start()

    async def cog_unload(self):
        self.check_reminders.cancel()

    # ── Persistent reminders ─────────────────────────────────────────────────
    @tasks.loop(seconds=30)
    async def check_reminders(self):
        try:
            result = await query(
                get_service_client().table("reminders")
                .select("*")
                .lte("remind_at", now_utc().isoformat())
                .order("remind_at")
                .limit(50)
            )
            for row in result.data:
                await self._deliver_reminder(row)
        except Exception as e:  # keep the loop alive no matter what
            log.warning("Reminder check failed: %s", e)

    @check_reminders.before_loop
    async def _before_check_reminders(self):
        await self.bot.wait_until_ready()

    async def _deliver_reminder(self, row: dict):
        text = f"⏰ **Reminder:** {row['message']}"
        try:
            user = self.bot.get_user(row["user_id"]) or await self.bot.fetch_user(row["user_id"])
            try:
                await user.send(text)
            except (discord.Forbidden, discord.HTTPException):
                channel = self.bot.get_channel(row["channel_id"])
                if channel:
                    await channel.send(f"{user.mention} {text}", allowed_mentions=discord.AllowedMentions(users=[user]))
        except discord.HTTPException as e:
            log.info("Dropping undeliverable reminder %s: %s", row["id"], e)
        # Delivered or undeliverable — either way it must not fire again.
        await query(get_service_client().table("reminders").delete().eq("id", row["id"]))

    @app_commands.command(name="remindme", description="Set a reminder (e.g. 10m, 2h, 1d)")
    @app_commands.describe(time="Time until reminder (e.g. 10m, 2h, 1d, 1h30m — max 30d)", message="What to remind you about")
    async def remindme(self, interaction: discord.Interaction, time: str, message: app_commands.Range[str, 1, 500]):
        try:
            seconds = parse_duration(time)
        except ValueError:
            await interaction.response.send_message("❌ Invalid time format. Use `10s`, `5m`, `2h`, `1d` or `1h30m`.", ephemeral=True)
            return
        if not 0 < seconds <= MAX_REMINDER_SECS:
            await interaction.response.send_message("❌ Reminders must be between 1 second and 30 days.", ephemeral=True)
            return
        await interaction.response.defer()
        db = get_service_client()
        existing = await query(db.table("reminders").select("id").eq("user_id", interaction.user.id))
        if len(existing.data) >= MAX_REMINDERS_PER_USER:
            await interaction.followup.send(f"❌ You already have {MAX_REMINDERS_PER_USER} active reminders. Use `/cancelreminder` first.")
            return
        remind_at = now_utc() + timedelta(seconds=seconds)
        await query(db.table("reminders").insert({
            "user_id": interaction.user.id,
            "channel_id": interaction.channel_id,
            "guild_id": interaction.guild_id,
            "message": message,
            "remind_at": remind_at.isoformat(),
        }))
        await interaction.followup.send(
            f"⏰ Got it! I'll remind you about **{message}** {discord.utils.format_dt(remind_at, 'R')}."
        )

    @app_commands.command(name="reminders", description="List your active reminders")
    async def reminders(self, interaction: discord.Interaction):
        await interaction.response.defer(ephemeral=True)
        result = await query(
            get_service_client().table("reminders").select("*").eq("user_id", interaction.user.id).order("remind_at")
        )
        if not result.data:
            await interaction.followup.send("You have no active reminders.", ephemeral=True)
            return
        lines = [
            f"`#{r['id']}` {discord.utils.format_dt(parse_ts(r['remind_at']), 'R')} — {r['message'][:100]}"
            for r in result.data
        ]
        embed = discord.Embed(title="⏰ Your reminders", description="\n".join(lines), color=0x5865F2)
        embed.set_footer(text="Cancel one with /cancelreminder <id>")
        await interaction.followup.send(embed=embed, ephemeral=True)

    @app_commands.command(name="cancelreminder", description="Cancel one of your reminders")
    @app_commands.describe(id="Reminder ID (shown in /reminders)")
    async def cancelreminder(self, interaction: discord.Interaction, id: int):
        await interaction.response.defer(ephemeral=True)
        db = get_service_client()
        found = await query(db.table("reminders").select("id").eq("id", id).eq("user_id", interaction.user.id))
        if not found.data:
            await interaction.followup.send("❌ No reminder with that ID found for you.", ephemeral=True)
            return
        await query(db.table("reminders").delete().eq("id", id).eq("user_id", interaction.user.id))
        await interaction.followup.send(f"🗑️ Cancelled reminder `#{id}`.", ephemeral=True)

    # ── Info / lookups ───────────────────────────────────────────────────────
    @app_commands.command(name="weather", description="Get current weather for a city")
    @app_commands.describe(city="City name")
    async def weather(self, interaction: discord.Interaction, city: str):
        await interaction.response.defer()
        async with aiohttp.ClientSession() as session:
            url = f"https://wttr.in/{city.replace(' ', '+')}?format=j1"
            async with session.get(url) as resp:
                if resp.status != 200:
                    await interaction.followup.send("❌ Couldn't fetch weather. Check the city name.")
                    return
                data = await resp.json()

        current = data["current_condition"][0]
        area = data["nearest_area"][0]
        area_name = area["areaName"][0]["value"]
        country = area["country"][0]["value"]

        embed = discord.Embed(title=f"🌤️ Weather in {area_name}, {country}", color=0x00BFFF)
        embed.add_field(name="🌡️ Temperature", value=f"{current['temp_C']}°C / {current['temp_F']}°F", inline=True)
        embed.add_field(name="🤔 Feels Like", value=f"{current['FeelsLikeC']}°C", inline=True)
        embed.add_field(name="☁️ Condition", value=current["weatherDesc"][0]["value"], inline=True)
        embed.add_field(name="💧 Humidity", value=f"{current['humidity']}%", inline=True)
        embed.add_field(name="💨 Wind", value=f"{current['windspeedKmph']} km/h", inline=True)
        embed.set_footer(text="Powered by wttr.in")
        await interaction.followup.send(embed=embed)

    @app_commands.command(name="translate", description="Translate text to another language")
    @app_commands.describe(lang="Target language code (e.g. es, fr, ja)", text="Text to translate")
    async def translate(self, interaction: discord.Interaction, lang: str, text: str):
        await interaction.response.defer()
        async with aiohttp.ClientSession() as session:
            params = {"q": text, "langpair": f"en|{lang}"}
            async with session.get("https://api.mymemory.translated.net/get", params=params) as resp:
                if resp.status != 200:
                    await interaction.followup.send("❌ Translation failed.")
                    return
                data = await resp.json()

        translated = data.get("responseData", {}).get("translatedText", "")
        if not translated:
            await interaction.followup.send("❌ Couldn't translate. Check the language code (e.g. `es`, `fr`, `ja`).")
            return

        embed = discord.Embed(title="🌐 Translation", color=0x57F287)
        embed.add_field(name="Original", value=text, inline=False)
        embed.add_field(name=f"Translated ({lang.upper()})", value=translated, inline=False)
        embed.set_footer(text="Powered by MyMemory")
        await interaction.followup.send(embed=embed)

    @app_commands.command(name="define", description="Look up the definition of an English word")
    @app_commands.describe(word="Word to define")
    async def define(self, interaction: discord.Interaction, word: app_commands.Range[str, 1, 60]):
        await interaction.response.defer()
        url = f"https://api.dictionaryapi.dev/api/v2/entries/en/{quote(word.strip().lower())}"
        try:
            async with aiohttp.ClientSession(timeout=HTTP_TIMEOUT) as session:
                async with session.get(url) as resp:
                    if resp.status == 404:
                        await interaction.followup.send(f"❌ No definition found for **{word}**.")
                        return
                    if resp.status != 200:
                        await interaction.followup.send("❌ The dictionary service is unavailable right now.")
                        return
                    data = await resp.json()
        except (aiohttp.ClientError, TimeoutError):
            await interaction.followup.send("❌ The dictionary service is unavailable right now.")
            return

        entry = data[0]
        embed = discord.Embed(title=f"📖 {entry.get('word', word)}", color=0x5865F2)
        if entry.get("phonetic"):
            embed.description = f"*{entry['phonetic']}*"
        for meaning in entry.get("meanings", [])[:3]:
            definition = meaning["definitions"][0]
            value = definition["definition"]
            if definition.get("example"):
                value += f"\n> *{definition['example']}*"
            embed.add_field(name=meaning.get("partOfSpeech", "—").title(), value=value[:1000], inline=False)
        embed.set_footer(text="Powered by dictionaryapi.dev")
        await interaction.followup.send(embed=embed)

    @app_commands.command(name="calc", description="Evaluate a math expression (e.g. 2*(3+4)^2)")
    @app_commands.describe(expression="Expression using + - * / // % ** ^ and parentheses")
    async def calc(self, interaction: discord.Interaction, expression: str):
        try:
            result = safe_eval(expression)
        except ZeroDivisionError:
            await interaction.response.send_message("❌ Division by zero.", ephemeral=True)
            return
        except ValueError as e:
            await interaction.response.send_message(f"❌ {e}", ephemeral=True)
            return
        embed = discord.Embed(title="🧮 Calculator", color=0x57F287)
        embed.add_field(name="Expression", value=f"`{expression[:200]}`", inline=False)
        embed.add_field(name="Result", value=f"**{format_number(result)}**", inline=False)
        await interaction.response.send_message(embed=embed)

    @app_commands.command(name="choose", description="Pick one option at random (separate with commas)")
    @app_commands.describe(options="Comma-separated options, e.g. pizza, sushi, tacos")
    async def choose(self, interaction: discord.Interaction, options: str):
        choices = [o.strip() for o in options.split(",") if o.strip()]
        if len(choices) < 2:
            await interaction.response.send_message("❌ Give me at least two options, separated by commas.", ephemeral=True)
            return
        await interaction.response.send_message(f"🤔 I choose… **{random.choice(choices)}**")

    @app_commands.command(name="ping", description="Check the bot's latency")
    async def ping(self, interaction: discord.Interaction):
        await interaction.response.send_message(f"🏓 Pong! **{round(self.bot.latency * 1000)} ms**")

    @app_commands.command(name="avatar", description="Show a member's avatar")
    @app_commands.describe(member="Member (defaults to you)")
    async def avatar(self, interaction: discord.Interaction, member: discord.Member = None):
        member = member or interaction.user
        embed = discord.Embed(title=f"🖼️ {member.display_name}'s avatar", color=member.color or 0x5865F2)
        embed.set_image(url=member.display_avatar.url)
        await interaction.response.send_message(embed=embed)

    @app_commands.command(name="serverinfo", description="Show server information")
    async def serverinfo(self, interaction: discord.Interaction):
        g = interaction.guild
        embed = discord.Embed(title=f"📊 {g.name}", color=0x5865F2)
        embed.set_thumbnail(url=g.icon.url if g.icon else None)
        embed.add_field(name="👑 Owner", value=str(g.owner), inline=True)
        embed.add_field(name="👥 Members", value=str(g.member_count), inline=True)
        embed.add_field(name="💬 Channels", value=str(len(g.channels)), inline=True)
        embed.add_field(name="🎭 Roles", value=str(len(g.roles)), inline=True)
        embed.add_field(name="📅 Created", value=g.created_at.strftime("%Y-%m-%d"), inline=True)
        await interaction.response.send_message(embed=embed)

    @app_commands.command(name="userinfo", description="Show info about a user")
    @app_commands.describe(member="Member to look up (defaults to you)")
    async def userinfo(self, interaction: discord.Interaction, member: discord.Member = None):
        member = member or interaction.user
        embed = discord.Embed(title=f"👤 {member}", color=member.color)
        embed.set_thumbnail(url=member.display_avatar.url)
        embed.add_field(name="🆔 ID", value=str(member.id), inline=True)
        embed.add_field(name="🎭 Top Role", value=member.top_role.mention, inline=True)
        embed.add_field(name="📅 Joined Server", value=member.joined_at.strftime("%Y-%m-%d"), inline=True)
        embed.add_field(name="📅 Account Created", value=member.created_at.strftime("%Y-%m-%d"), inline=True)
        embed.add_field(name="🤖 Bot", value="Yes" if member.bot else "No", inline=True)
        await interaction.response.send_message(embed=embed)


async def setup(bot):
    await bot.add_cog(Utility(bot))
