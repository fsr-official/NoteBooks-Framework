import asyncio
import logging
import random
from collections import defaultdict
from datetime import datetime

import discord
from discord import app_commands
from discord.ext import commands

from db import get_service_client, query
from utils import cooldown_remaining, format_duration, now_utc, role_error

log = logging.getLogger(__name__)

xp_cooldowns: dict = {}
XP_PER_MESSAGE = (15, 25)
XP_COOLDOWN_SECS = 60

DAILY_COINS = 200
DAILY_COOLDOWN_SECS = 24 * 3600
WORK_COOLDOWN_SECS = 3600
WORK_PAYOUT = (50, 150)
MAX_BET = 1_000_000
MAX_SHOP_ITEMS = 25

SLOT_SYMBOLS = ["🍒", "🍋", "🍇", "🔔", "⭐", "💎"]
WORK_JOBS = [
    "debugged a stubborn production issue",
    "delivered pizzas all afternoon",
    "walked a very energetic dog",
    "streamed to three loyal viewers",
    "repaired a neighbour's laptop",
    "sold homemade cookies at the market",
    "moderated a chaotic group chat",
    "wrote a surprisingly good poem on commission",
]

# One lock per (guild, user) so rapid-fire commands can't double-spend coins.
_econ_locks: dict = defaultdict(asyncio.Lock)


def econ_lock(guild_id: int, user_id: int) -> asyncio.Lock:
    return _econ_locks[(guild_id, user_id)]


def xp_for_level(level: int) -> int:
    return 5 * (level ** 2) + 50 * level + 100


async def get_level(guild_id: int, user_id: int) -> dict:
    db = get_service_client()
    result = await query(
        db.table("levels").select("*").eq("guild_id", guild_id).eq("user_id", user_id)
    )
    return result.data[0] if result.data else {"guild_id": guild_id, "user_id": user_id, "xp": 0, "level": 0}


async def save_level(data: dict):
    await query(get_service_client().table("levels").upsert(data))


async def get_economy(guild_id: int, user_id: int) -> dict:
    db = get_service_client()
    result = await query(
        db.table("economy").select("*").eq("guild_id", guild_id).eq("user_id", user_id)
    )
    return result.data[0] if result.data else {
        "guild_id": guild_id, "user_id": user_id, "coins": 0, "last_daily": None, "last_work": None,
    }


async def save_economy(data: dict):
    # Don't send last_work until it has a value, so older databases without the
    # column keep working for /daily, /give etc. (run the migration to enable /work).
    if data.get("last_work") is None:
        data = {k: v for k, v in data.items() if k != "last_work"}
    await query(get_service_client().table("economy").upsert(data))


async def grant_level_roles(member: discord.Member, level: int) -> list:
    """Give `member` every reward role up to `level`. Returns the roles actually added."""
    try:
        result = await query(
            get_service_client().table("level_roles")
            .select("level, role_id")
            .eq("guild_id", member.guild.id)
            .lte("level", level)
        )
    except Exception as e:  # table missing etc. — never break XP over it
        log.warning("Could not load level_roles: %s", e)
        return []
    granted = []
    for row in result.data:
        role = member.guild.get_role(row["role_id"])
        if role is None or role in member.roles or role.managed or role >= member.guild.me.top_role:
            continue
        try:
            await member.add_roles(role, reason=f"Reached level {row['level']}")
            granted.append(role)
        except (discord.Forbidden, discord.HTTPException):
            pass
    return granted


class Levels(commands.Cog):
    """⭐ Levels & Economy commands."""

    HELP_TITLE = "⭐ Levels & Economy"

    def __init__(self, bot):
        self.bot = bot

    # ── XP from chatting ─────────────────────────────────────────────────────
    @commands.Cog.listener()
    async def on_message(self, message):
        if message.author.bot or not message.guild:
            return
        key = (message.guild.id, message.author.id)
        now = datetime.utcnow()
        last = xp_cooldowns.get(key)
        if last and (now - last).total_seconds() < XP_COOLDOWN_SECS:
            return
        xp_cooldowns[key] = now
        user = await get_level(message.guild.id, message.author.id)
        user["xp"] += random.randint(*XP_PER_MESSAGE)
        needed = xp_for_level(user["level"])
        if user["xp"] >= needed:
            user["xp"] -= needed
            user["level"] += 1
            text = f"🎉 {message.author.mention} leveled up to **Level {user['level']}**! 🎊"
            roles = await grant_level_roles(message.author, user["level"])
            if roles:
                text += f"\n🎁 New role{'s' if len(roles) > 1 else ''}: {', '.join(r.mention for r in roles)}"
            try:
                await message.channel.send(text, allowed_mentions=discord.AllowedMentions(users=[message.author]))
            except discord.Forbidden:
                pass
        await save_level(user)

    @app_commands.command(name="rank", description="Show your XP rank")
    @app_commands.describe(member="Member to check (defaults to you)")
    async def rank(self, interaction: discord.Interaction, member: discord.Member = None):
        await interaction.response.defer()
        member = member or interaction.user
        user = await get_level(interaction.guild_id, member.id)
        needed = xp_for_level(user["level"])
        result = await query(
            get_service_client().table("levels")
            .select("user_id, xp, level")
            .eq("guild_id", interaction.guild_id)
            .order("level", desc=True)
            .order("xp", desc=True)
        )
        rank = next((i + 1 for i, r in enumerate(result.data) if r["user_id"] == member.id), len(result.data) + 1)
        embed = discord.Embed(title=f"⭐ {member.display_name}'s Rank", color=member.color or 0x5865F2)
        embed.set_thumbnail(url=member.display_avatar.url)
        embed.add_field(name="🏅 Rank", value=f"#{rank}", inline=True)
        embed.add_field(name="⚡ Level", value=str(user["level"]), inline=True)
        embed.add_field(name="✨ XP", value=f"{user['xp']} / {needed}", inline=True)
        await interaction.followup.send(embed=embed)

    @app_commands.command(name="leaderboard", description="Show the top 10 XP leaderboard")
    async def leaderboard(self, interaction: discord.Interaction):
        await interaction.response.defer()
        result = await query(
            get_service_client().table("levels")
            .select("user_id, xp, level")
            .eq("guild_id", interaction.guild_id)
            .order("level", desc=True)
            .order("xp", desc=True)
            .limit(10)
        )
        if not result.data:
            await interaction.followup.send("No XP data yet. Start chatting!")
            return
        embed = discord.Embed(title=f"🏆 XP Leaderboard — {interaction.guild.name}", color=0xFFD700)
        medals = ["🥇", "🥈", "🥉"]
        for i, row in enumerate(result.data):
            member = interaction.guild.get_member(row["user_id"])
            name = member.display_name if member else f"Unknown ({row['user_id']})"
            prefix = medals[i] if i < 3 else f"#{i + 1}"
            embed.add_field(name=f"{prefix} {name}", value=f"Level {row['level']} • {row['xp']} XP", inline=False)
        await interaction.followup.send(embed=embed)

    # ── Level role rewards ───────────────────────────────────────────────────
    levelrole = app_commands.Group(
        name="levelrole",
        description="Roles awarded for reaching a level",
        default_permissions=discord.Permissions(manage_roles=True),
        guild_only=True,
    )

    @levelrole.command(name="add", description="Award a role when members reach a level")
    @app_commands.describe(level="Level that unlocks the role", role="Role to award")
    @app_commands.checks.has_permissions(manage_roles=True)
    async def levelrole_add(self, interaction: discord.Interaction, level: app_commands.Range[int, 1, 1000], role: discord.Role):
        if err := role_error(interaction.guild, interaction.user, role):
            await interaction.response.send_message(f"❌ {err}", ephemeral=True)
            return
        await query(get_service_client().table("level_roles").upsert({
            "guild_id": interaction.guild_id, "level": level, "role_id": role.id,
        }))
        await interaction.response.send_message(f"✅ Members reaching **Level {level}** will now get {role.mention}.", ephemeral=True)

    @levelrole.command(name="remove", description="Stop awarding the role for a level")
    @app_commands.describe(level="Level to remove the reward from")
    @app_commands.checks.has_permissions(manage_roles=True)
    async def levelrole_remove(self, interaction: discord.Interaction, level: app_commands.Range[int, 1, 1000]):
        await query(
            get_service_client().table("level_roles").delete().eq("guild_id", interaction.guild_id).eq("level", level)
        )
        await interaction.response.send_message(f"✅ Removed the reward for **Level {level}**.", ephemeral=True)

    @levelrole.command(name="list", description="Show all level role rewards")
    async def levelrole_list(self, interaction: discord.Interaction):
        result = await query(
            get_service_client().table("level_roles").select("level, role_id").eq("guild_id", interaction.guild_id).order("level")
        )
        if not result.data:
            await interaction.response.send_message("No level rewards set up yet.", ephemeral=True)
            return
        lines = [f"**Level {r['level']}** → <@&{r['role_id']}>" for r in result.data]
        await interaction.response.send_message(
            embed=discord.Embed(title="🎁 Level rewards", description="\n".join(lines), color=0xFFD700),
            ephemeral=True,
        )

    # ── Coins ────────────────────────────────────────────────────────────────
    @app_commands.command(name="balance", description="Check your coin balance")
    @app_commands.describe(member="Member to check (defaults to you)")
    async def balance(self, interaction: discord.Interaction, member: discord.Member = None):
        await interaction.response.defer()
        member = member or interaction.user
        econ = await get_economy(interaction.guild_id, member.id)
        embed = discord.Embed(
            title=f"💰 {member.display_name}'s Balance",
            description=f"**{econ['coins']:,}** coins",
            color=0xFFD700,
        )
        await interaction.followup.send(embed=embed)

    @app_commands.command(name="daily", description="Claim your daily 200 coins")
    async def daily(self, interaction: discord.Interaction):
        await interaction.response.defer()
        async with econ_lock(interaction.guild_id, interaction.user.id):
            econ = await get_economy(interaction.guild_id, interaction.user.id)
            remaining = cooldown_remaining(econ["last_daily"], DAILY_COOLDOWN_SECS)
            if remaining:
                hours, rem = divmod(remaining, 3600)
                await interaction.followup.send(f"⏳ Come back in **{hours}h {rem // 60}m** for your next daily!")
                return
            econ["coins"] += DAILY_COINS
            econ["last_daily"] = now_utc().isoformat()
            await save_economy(econ)
        embed = discord.Embed(
            title="💰 Daily Coins Claimed!",
            description=f"You received **{DAILY_COINS:,}** coins!\nTotal: **{econ['coins']:,}** coins",
            color=0xFFD700,
        )
        await interaction.followup.send(embed=embed)

    @app_commands.command(name="work", description="Work a quick job for coins (once an hour)")
    async def work(self, interaction: discord.Interaction):
        await interaction.response.defer()
        async with econ_lock(interaction.guild_id, interaction.user.id):
            econ = await get_economy(interaction.guild_id, interaction.user.id)
            remaining = cooldown_remaining(econ.get("last_work"), WORK_COOLDOWN_SECS)
            if remaining:
                await interaction.followup.send(f"⏳ You're tired! Rest for **{format_duration(remaining)}** before working again.")
                return
            earned = random.randint(*WORK_PAYOUT)
            econ["coins"] += earned
            econ["last_work"] = now_utc().isoformat()
            await save_economy(econ)
        embed = discord.Embed(
            title="💼 Hard Work Pays Off",
            description=f"You {random.choice(WORK_JOBS)} and earned **{earned:,}** coins!\nTotal: **{econ['coins']:,}** coins",
            color=0x57F287,
        )
        await interaction.followup.send(embed=embed)

    @app_commands.command(name="give", description="Give coins to another member")
    @app_commands.describe(member="Who to give coins to", amount="Amount to give")
    async def give(self, interaction: discord.Interaction, member: discord.Member, amount: app_commands.Range[int, 1]):
        await interaction.response.defer()
        if member == interaction.user or member.bot:
            await interaction.followup.send("❌ You can't give coins to yourself or to a bot.", ephemeral=True)
            return
        async with econ_lock(interaction.guild_id, interaction.user.id):
            sender = await get_economy(interaction.guild_id, interaction.user.id)
            if sender["coins"] < amount:
                await interaction.followup.send(f"❌ You only have **{sender['coins']:,}** coins.", ephemeral=True)
                return
            receiver = await get_economy(interaction.guild_id, member.id)
            sender["coins"] -= amount
            receiver["coins"] += amount
            await save_economy(sender)
            await save_economy(receiver)
        await interaction.followup.send(
            f"✅ **{interaction.user.display_name}** gave **{amount:,}** coins to **{member.display_name}**!"
        )

    @app_commands.command(name="gamble", description="Bet coins on a 50/50 coin flip")
    @app_commands.describe(amount="Coins to bet")
    async def gamble(self, interaction: discord.Interaction, amount: app_commands.Range[int, 1, MAX_BET]):
        await interaction.response.defer()
        async with econ_lock(interaction.guild_id, interaction.user.id):
            econ = await get_economy(interaction.guild_id, interaction.user.id)
            if econ["coins"] < amount:
                await interaction.followup.send(f"❌ You only have **{econ['coins']:,}** coins.", ephemeral=True)
                return
            won = random.random() < 0.5
            econ["coins"] += amount if won else -amount
            await save_economy(econ)
        embed = discord.Embed(
            title="🪙 You won!" if won else "🪙 You lost!",
            description=(f"+**{amount:,}** coins" if won else f"-**{amount:,}** coins") + f"\nBalance: **{econ['coins']:,}** coins",
            color=0x57F287 if won else 0xED4245,
        )
        await interaction.followup.send(embed=embed)

    @app_commands.command(name="slots", description="Spin the slot machine (pair +50%, triple x5, 💎💎💎 x10)")
    @app_commands.describe(bet="Coins to bet")
    async def slots(self, interaction: discord.Interaction, bet: app_commands.Range[int, 1, MAX_BET]):
        await interaction.response.defer()
        async with econ_lock(interaction.guild_id, interaction.user.id):
            econ = await get_economy(interaction.guild_id, interaction.user.id)
            if econ["coins"] < bet:
                await interaction.followup.send(f"❌ You only have **{econ['coins']:,}** coins.", ephemeral=True)
                return
            reels = [random.choice(SLOT_SYMBOLS) for _ in range(3)]
            distinct = len(set(reels))
            if distinct == 1:
                delta = bet * (10 if reels[0] == "💎" else 5)
                title, color = "🎰 JACKPOT!", 0xFFD700
            elif distinct == 2:
                delta = bet // 2
                title, color = "🎰 A pair!", 0x57F287
            else:
                delta = -bet
                title, color = "🎰 No match", 0xED4245
            econ["coins"] += delta
            await save_economy(econ)
        result = f"+**{delta:,}** coins" if delta > 0 else (f"-**{-delta:,}** coins" if delta < 0 else "Bet returned")
        embed = discord.Embed(
            title=title,
            description=f"**[ {' | '.join(reels)} ]**\n\n{result}\nBalance: **{econ['coins']:,}** coins",
            color=color,
        )
        await interaction.followup.send(embed=embed)

    @app_commands.command(name="richest", description="Show the top 10 richest members")
    async def richest(self, interaction: discord.Interaction):
        await interaction.response.defer()
        result = await query(
            get_service_client().table("economy")
            .select("user_id, coins")
            .eq("guild_id", interaction.guild_id)
            .gt("coins", 0)
            .order("coins", desc=True)
            .limit(10)
        )
        if not result.data:
            await interaction.followup.send("Nobody has any coins yet. Try `/daily`!")
            return
        embed = discord.Embed(title=f"💎 Richest Members — {interaction.guild.name}", color=0xFFD700)
        medals = ["🥇", "🥈", "🥉"]
        for i, row in enumerate(result.data):
            member = interaction.guild.get_member(row["user_id"])
            name = member.display_name if member else f"Unknown ({row['user_id']})"
            prefix = medals[i] if i < 3 else f"#{i + 1}"
            embed.add_field(name=f"{prefix} {name}", value=f"{row['coins']:,} coins", inline=False)
        await interaction.followup.send(embed=embed)

    # ── Role shop ────────────────────────────────────────────────────────────
    async def _shop_items(self, guild_id: int) -> list:
        result = await query(
            get_service_client().table("shop_items").select("*").eq("guild_id", guild_id).order("price")
        )
        return result.data

    async def _item_autocomplete(self, interaction: discord.Interaction, current: str):
        try:
            items = await self._shop_items(interaction.guild_id)
        except Exception:
            return []
        current = current.lower()
        return [
            app_commands.Choice(name=f"{i['name']} — {i['price']:,} coins"[:100], value=i["name"])
            for i in items if current in i["name"].lower()
        ][:25]

    @app_commands.command(name="shop", description="Browse the role shop")
    @app_commands.guild_only()
    async def shop(self, interaction: discord.Interaction):
        await interaction.response.defer()
        items = await self._shop_items(interaction.guild_id)
        if not items:
            await interaction.followup.send("🛒 The shop is empty. Admins can add roles with `/shopadd`.")
            return
        embed = discord.Embed(title=f"🛒 {interaction.guild.name} Shop", color=0xFFD700)
        for item in items:
            desc = item.get("description") or "No description"
            embed.add_field(
                name=f"{item['name']} — {item['price']:,} 💰",
                value=f"<@&{item['role_id']}>\n{desc}",
                inline=False,
            )
        embed.set_footer(text="Buy with /buy <item>")
        await interaction.followup.send(embed=embed)

    @app_commands.command(name="buy", description="Buy a role from the shop")
    @app_commands.describe(item="Name of the shop item")
    @app_commands.autocomplete(item=_item_autocomplete)
    @app_commands.guild_only()
    async def buy(self, interaction: discord.Interaction, item: str):
        await interaction.response.defer()
        items = await self._shop_items(interaction.guild_id)
        match = next((i for i in items if i["name"].lower() == item.lower()), None)
        if not match:
            await interaction.followup.send("❌ That item isn't in the shop. See `/shop`.")
            return
        role = interaction.guild.get_role(match["role_id"])
        if role is None:
            await interaction.followup.send("❌ That role no longer exists. Ask an admin to fix the shop.")
            return
        if role in interaction.user.roles:
            await interaction.followup.send(f"❌ You already have {role.mention}.")
            return
        async with econ_lock(interaction.guild_id, interaction.user.id):
            econ = await get_economy(interaction.guild_id, interaction.user.id)
            if econ["coins"] < match["price"]:
                await interaction.followup.send(f"❌ You need **{match['price']:,}** coins but only have **{econ['coins']:,}**.")
                return
            try:
                await interaction.user.add_roles(role, reason=f"Bought from the shop ({match['price']} coins)")
            except (discord.Forbidden, discord.HTTPException):
                await interaction.followup.send("❌ I couldn't give you that role (it may be above my highest role). You weren't charged.")
                return
            econ["coins"] -= match["price"]
            await save_economy(econ)
        await interaction.followup.send(
            f"🛍️ You bought {role.mention} for **{match['price']:,}** coins! Balance: **{econ['coins']:,}**",
            allowed_mentions=discord.AllowedMentions.none(),
        )

    @app_commands.command(name="shopadd", description="Add a role to the shop (admin)")
    @app_commands.describe(name="Item name", price="Price in coins", role="Role the item grants", description="Short description")
    @app_commands.default_permissions(manage_roles=True)
    @app_commands.checks.has_permissions(manage_roles=True)
    @app_commands.guild_only()
    async def shopadd(self, interaction: discord.Interaction, name: app_commands.Range[str, 1, 50],
                      price: app_commands.Range[int, 1, 100_000_000], role: discord.Role,
                      description: app_commands.Range[str, 0, 200] = None):
        if err := role_error(interaction.guild, interaction.user, role):
            await interaction.response.send_message(f"❌ {err}", ephemeral=True)
            return
        await interaction.response.defer(ephemeral=True)
        items = await self._shop_items(interaction.guild_id)
        if len(items) >= MAX_SHOP_ITEMS:
            await interaction.followup.send(f"❌ The shop is full ({MAX_SHOP_ITEMS} items max).", ephemeral=True)
            return
        if any(i["name"].lower() == name.lower() for i in items):
            await interaction.followup.send("❌ An item with that name already exists.", ephemeral=True)
            return
        await query(get_service_client().table("shop_items").insert({
            "guild_id": interaction.guild_id,
            "name": name,
            "price": price,
            "role_id": role.id,
            "description": description,
        }))
        await interaction.followup.send(f"✅ Added **{name}** ({role.mention}) for **{price:,}** coins.", ephemeral=True)

    @app_commands.command(name="shopremove", description="Remove an item from the shop (admin)")
    @app_commands.describe(item="Name of the shop item")
    @app_commands.autocomplete(item=_item_autocomplete)
    @app_commands.default_permissions(manage_roles=True)
    @app_commands.checks.has_permissions(manage_roles=True)
    @app_commands.guild_only()
    async def shopremove(self, interaction: discord.Interaction, item: str):
        await interaction.response.defer(ephemeral=True)
        items = await self._shop_items(interaction.guild_id)
        match = next((i for i in items if i["name"].lower() == item.lower()), None)
        if not match:
            await interaction.followup.send("❌ That item isn't in the shop.", ephemeral=True)
            return
        await query(get_service_client().table("shop_items").delete().eq("id", match["id"]).eq("guild_id", interaction.guild_id))
        await interaction.followup.send(f"✅ Removed **{match['name']}** from the shop.", ephemeral=True)


async def setup(bot):
    await bot.add_cog(Levels(bot))
