import discord
from discord import app_commands
from discord.ext import commands
import aiohttp
import random
import asyncio
import html


EIGHT_BALL_RESPONSES = [
    "🟢 It is certain.", "🟢 Without a doubt.", "🟢 Yes, definitely!",
    "🟢 You may rely on it.", "🟢 Most likely.", "🟢 Outlook good.",
    "🟢 Signs point to yes.", "🟢 As I see it, yes.",
    "🟡 Reply hazy, try again.", "🟡 Ask again later.",
    "🟡 Better not tell you now.", "🟡 Cannot predict now.",
    "🟡 Concentrate and ask again.",
    "🔴 Don't count on it.", "🔴 My reply is no.", "🔴 My sources say no.",
    "🔴 Outlook not so good.", "🔴 Very doubtful.",
]

HTTP_TIMEOUT = aiohttp.ClientTimeout(total=10)


async def fetch_json(url: str):
    """GET a JSON endpoint; returns None on any network/HTTP/parse failure."""
    try:
        async with aiohttp.ClientSession(timeout=HTTP_TIMEOUT) as session:
            async with session.get(url) as resp:
                if resp.status != 200:
                    return None
                return await resp.json(content_type=None)
    except (aiohttp.ClientError, asyncio.TimeoutError, ValueError):
        return None


RPS_EMOJIS = {"rock": "🪨", "paper": "📄", "scissors": "✂️"}
RPS_WINS = {"rock": "scissors", "paper": "rock", "scissors": "paper"}


class Fun(commands.Cog):
    """🎮 Fun commands."""

    HELP_TITLE = "🎮 Fun"

    def __init__(self, bot):
        self.bot = bot
        self.trivia_active = set()

    @app_commands.command(name="8ball", description="Ask the magic 8-ball a question")
    @app_commands.describe(question="Your question")
    async def eight_ball(self, interaction: discord.Interaction, question: str):
        response = random.choice(EIGHT_BALL_RESPONSES)
        embed = discord.Embed(color=0x5865F2)
        embed.add_field(name="❓ Question", value=question, inline=False)
        embed.add_field(name="🎱 Answer", value=response, inline=False)
        await interaction.response.send_message(embed=embed)

    @app_commands.command(name="trivia", description="Start a trivia question — first to answer wins!")
    async def trivia(self, interaction: discord.Interaction):
        if interaction.channel_id in self.trivia_active:
            await interaction.response.send_message("❌ A trivia question is already active in this channel!", ephemeral=True)
            return

        await interaction.response.defer()

        async with aiohttp.ClientSession() as session:
            async with session.get("https://opentdb.com/api.php?amount=1&type=multiple") as resp:
                if resp.status != 200:
                    await interaction.followup.send("❌ Couldn't fetch a trivia question right now.")
                    return
                data = await resp.json()

        q = data["results"][0]
        question = html.unescape(q["question"])
        correct = html.unescape(q["correct_answer"])
        options = [html.unescape(a) for a in q["incorrect_answers"]] + [correct]
        random.shuffle(options)
        correct_letter = next(l for l, o in zip("ABCD", options) if o == correct)

        embed = discord.Embed(title="🧠 Trivia Time!", description=question, color=0xFEE75C)
        embed.add_field(
            name="Options",
            value="\n".join(f"**{l}.** {o}" for l, o in zip("ABCD", options)),
            inline=False,
        )
        embed.add_field(name="Category", value=q["category"], inline=True)
        embed.add_field(name="Difficulty", value=q["difficulty"].title(), inline=True)
        embed.set_footer(text="Type A, B, C, or D — you have 20 seconds!")
        await interaction.followup.send(embed=embed)

        self.trivia_active.add(interaction.channel_id)

        def check(m):
            return m.channel.id == interaction.channel_id and m.content.upper() in "ABCD" and len(m.content) == 1

        try:
            msg = await self.bot.wait_for("message", timeout=20.0, check=check)
            self.trivia_active.discard(interaction.channel_id)
            if msg.content.upper() == correct_letter:
                await interaction.channel.send(f"🎉 **{msg.author.mention} got it!** The answer was **{correct_letter}. {correct}**")
            else:
                await interaction.channel.send(f"❌ Wrong, {msg.author.mention}! The correct answer was **{correct_letter}. {correct}**")
        except asyncio.TimeoutError:
            self.trivia_active.discard(interaction.channel_id)
            await interaction.channel.send(f"⏰ Time's up! The answer was **{correct_letter}. {correct}**")

    @app_commands.command(name="poll", description="Create a poll with up to 5 options")
    @app_commands.describe(
        question="Poll question",
        option1="Option 1", option2="Option 2",
        option3="Option 3 (optional)", option4="Option 4 (optional)", option5="Option 5 (optional)"
    )
    async def poll(self, interaction: discord.Interaction,
                   question: str, option1: str, option2: str,
                   option3: str = None, option4: str = None, option5: str = None):
        options = [o for o in [option1, option2, option3, option4, option5] if o]
        number_emojis = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣"]
        embed = discord.Embed(
            title=f"📊 {question}",
            description="\n".join(f"{number_emojis[i]} {opt}" for i, opt in enumerate(options)),
            color=0x5865F2,
        )
        embed.set_footer(text=f"Poll by {interaction.user.display_name}")
        await interaction.response.send_message(embed=embed)
        msg = await interaction.original_response()
        for i in range(len(options)):
            await msg.add_reaction(number_emojis[i])

    @app_commands.command(name="roll", description="Roll dice (e.g. 2d6)")
    @app_commands.describe(dice="Dice notation e.g. 2d6, 1d20 (default: 1d6)")
    async def roll(self, interaction: discord.Interaction, dice: str = "1d6"):
        try:
            count_str, sides_str = dice.lower().split("d")
            count, sides = int(count_str or 1), int(sides_str)
            if count < 1 or count > 20 or sides < 2 or sides > 100:
                raise ValueError
        except ValueError:
            await interaction.response.send_message("❌ Invalid format. Use `NdN` e.g. `2d6`, `1d20`.", ephemeral=True)
            return
        rolls = [random.randint(1, sides) for _ in range(count)]
        embed = discord.Embed(title="🎲 Dice Roll", color=0xED4245)
        embed.add_field(name="Rolls", value=", ".join(str(r) for r in rolls), inline=True)
        if count > 1:
            embed.add_field(name="Total", value=str(sum(rolls)), inline=True)
        await interaction.response.send_message(embed=embed)

    @app_commands.command(name="coinflip", description="Flip a coin")
    async def coinflip(self, interaction: discord.Interaction):
        await interaction.response.send_message(random.choice(["🪙 Heads!", "🪙 Tails!"]))

    @app_commands.command(name="rps", description="Play rock paper scissors against the bot")
    @app_commands.describe(choice="Your choice")
    @app_commands.choices(choice=[
        app_commands.Choice(name="Rock 🪨", value="rock"),
        app_commands.Choice(name="Paper 📄", value="paper"),
        app_commands.Choice(name="Scissors ✂️", value="scissors"),
    ])
    async def rps(self, interaction: discord.Interaction, choice: app_commands.Choice[str]):
        bot_choice = random.choice(list(RPS_WINS.keys()))
        user_emoji = RPS_EMOJIS[choice.value]
        bot_emoji = RPS_EMOJIS[bot_choice]

        if choice.value == bot_choice:
            result = "🤝 It's a tie!"
        elif RPS_WINS[choice.value] == bot_choice:
            result = "🎉 You win!"
        else:
            result = "😈 I win!"

        await interaction.response.send_message(
            f"You: {user_emoji} **{choice.value}** vs Me: {bot_emoji} **{bot_choice}** — {result}"
        )


    # ── Random content from free public APIs ─────────────────────────────────
    @app_commands.command(name="joke", description="Hear a random joke")
    async def joke(self, interaction: discord.Interaction):
        await interaction.response.defer()
        data = await fetch_json("https://official-joke-api.appspot.com/random_joke")
        if not data or "setup" not in data:
            await interaction.followup.send("❌ Couldn't fetch a joke right now. Try again in a bit.")
            return
        embed = discord.Embed(title="😂 Joke", description=f"{data['setup']}\n\n||{data['punchline']}||", color=0xFEE75C)
        await interaction.followup.send(embed=embed)

    @app_commands.command(name="cat", description="Get a random cat picture")
    async def cat(self, interaction: discord.Interaction):
        await interaction.response.defer()
        data = await fetch_json("https://api.thecatapi.com/v1/images/search")
        if not data or not data[0].get("url"):
            await interaction.followup.send("❌ Couldn't fetch a cat right now. Try again in a bit.")
            return
        embed = discord.Embed(title="🐱 Meow!", color=0xEB459E)
        embed.set_image(url=data[0]["url"])
        await interaction.followup.send(embed=embed)

    @app_commands.command(name="dog", description="Get a random dog picture")
    async def dog(self, interaction: discord.Interaction):
        await interaction.response.defer()
        data = await fetch_json("https://dog.ceo/api/breeds/image/random")
        if not data or data.get("status") != "success":
            await interaction.followup.send("❌ Couldn't fetch a dog right now. Try again in a bit.")
            return
        embed = discord.Embed(title="🐶 Woof!", color=0xFAA61A)
        embed.set_image(url=data["message"])
        await interaction.followup.send(embed=embed)

    @app_commands.command(name="fact", description="Learn a random fact")
    async def fact(self, interaction: discord.Interaction):
        await interaction.response.defer()
        data = await fetch_json("https://uselessfacts.jsph.pl/api/v2/facts/random?language=en")
        if not data or not data.get("text"):
            await interaction.followup.send("❌ Couldn't fetch a fact right now. Try again in a bit.")
            return
        await interaction.followup.send(embed=discord.Embed(title="🧠 Did you know?", description=data["text"], color=0x57F287))

    @app_commands.command(name="ship", description="Check the compatibility of two members")
    @app_commands.describe(first="First member", second="Second member (defaults to you)")
    async def ship(self, interaction: discord.Interaction, first: discord.Member, second: discord.Member = None):
        second = second or interaction.user
        # Seeded by the (sorted) pair so the same pair always gets the same score.
        pair = sorted([first.id, second.id])
        score = random.Random(f"{pair[0]}-{pair[1]}").randint(0, 100)
        filled = score // 10
        bar = "❤️" * filled + "🖤" * (10 - filled)
        embed = discord.Embed(
            title="💘 Compatibility",
            description=f"**{first.display_name}** + **{second.display_name}**\n{bar} **{score}%**",
            color=0xEB459E,
        )
        await interaction.response.send_message(embed=embed)


async def setup(bot):
    await bot.add_cog(Fun(bot))
