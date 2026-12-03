import asyncio
import logging
import os

import discord
from discord import app_commands
from discord.ext import commands
from groq import Groq

from db import consume_discord_ai_quota

log = logging.getLogger(__name__)

GROQ_API_KEY = os.environ.get("DISCORD_GROQ_API_KEY")
MODEL = "openai/gpt-oss-120b"
MAX_QUESTION_LENGTH = 1000
MAX_REPLY_LENGTH = 1800

SYSTEM_PROMPT = """You are a friendly study-support assistant.
Answer academic and learning questions with clear explanations and useful examples.
If a request is not about learning or studying, briefly redirect the user to the relevant bot command or channel.
Keep replies concise and suitable for Discord. Avoid claiming certainty when the answer is unclear.
Do not mention or ping Discord users."""


class AI(commands.Cog):
    """📚 Study-support question answering powered by Groq."""

    HELP_TITLE = "📚 Study support"

    def __init__(self, bot):
        self.bot = bot
        if not GROQ_API_KEY:
            raise RuntimeError("DISCORD_GROQ_API_KEY environment variable is not set.")
        self.client = Groq(api_key=GROQ_API_KEY, timeout=30.0, max_retries=0)

    def _ask(self, question: str) -> str:
        response = self.client.chat.completions.create(
            model=MODEL,
            messages=[
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": question},
            ],
            max_tokens=800,
            temperature=0.4,
        )
        return (response.choices[0].message.content or "").strip()

    async def _send_reply(self, interaction: discord.Interaction, reply: str):
        if not reply:
            await interaction.followup.send("I couldn't generate a useful answer. Please try rephrasing.")
            return
        for index in range(0, len(reply), MAX_REPLY_LENGTH):
            await interaction.followup.send(
                reply[index:index + MAX_REPLY_LENGTH],
                allowed_mentions=discord.AllowedMentions.none(),
            )

    @app_commands.command(name="ask", description="Ask a study or learning question")
    @app_commands.describe(question="A question about something you're learning")
    @app_commands.checks.cooldown(
        1,
        15.0,
        key=lambda interaction: (interaction.guild_id, interaction.user.id),
    )
    async def ask(
        self,
        interaction: discord.Interaction,
        question: app_commands.Range[str, 1, MAX_QUESTION_LENGTH],
    ):
        await interaction.response.defer()
        question = question.strip()
        if not question:
            await interaction.followup.send("Please enter a study question.")
            return

        try:
            allowed = await consume_discord_ai_quota(
                interaction.guild_id,
                interaction.user.id,
            )
        except Exception:
            log.exception("Could not check the Discord study AI quota.")
            await interaction.followup.send(
                "Study AI is temporarily unavailable. Please try again later."
            )
            return

        if not allowed:
            await interaction.followup.send(
                "You've reached today's study AI limit for this server. Please try again tomorrow."
            )
            return

        try:
            loop = asyncio.get_running_loop()
            reply = await loop.run_in_executor(None, self._ask, question)
        except Exception:
            log.exception("Discord study AI request failed.")
            await interaction.followup.send(
                "Study AI couldn't answer right now. Please try again later."
            )
            return

        await self._send_reply(interaction, reply)


async def setup(bot):
    await bot.add_cog(AI(bot))
