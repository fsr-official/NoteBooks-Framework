import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import discord

import cogs.admin as admin_module


class VerificationMessageTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.guild = Mock()
        self.guild.id = 123
        self.channel = Mock()
        self.channel.id = 456
        self.member = Mock(spec=discord.Member)
        self.member.id = 789
        self.member.bot = False
        self.member.add_roles = AsyncMock()
        self.member.kick = AsyncMock()
        self.guild.get_role.return_value = Mock(spec=discord.Role)
        self.message = Mock()
        self.message.guild = self.guild
        self.message.author = self.member
        self.message.channel = self.channel
        self.message.content = "this is not accept"
        self.channel.send = AsyncMock()

        self.settings = {
            "verify_channel_id": self.channel.id,
            "verified_role_id": 321,
        }
        builder = Mock()
        builder.select.return_value = builder
        builder.eq.return_value = builder
        builder.limit.return_value = builder
        builder.delete.return_value = builder
        self.client = Mock()
        self.client.table.return_value = builder
        self.builder = builder
        self.pending = SimpleNamespace(
            data=[{
                "expires_at": (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
            }]
        )
        self.admin = admin_module.Admin(Mock())

    async def invoke_listener(self, content):
        self.message.content = content
        query = AsyncMock(side_effect=[self.pending, Mock()])
        with patch.object(admin_module, "get_settings", new=AsyncMock(return_value=self.settings)), \
                patch.object(admin_module, "get_service_client", return_value=self.client), \
                patch.object(admin_module, "query", new=query):
            await self.admin.on_message(self.message)
        return query

    async def test_non_accept_message_immediately_kicks_pending_member(self):
        query = await self.invoke_listener("no thanks")

        self.member.kick.assert_awaited_once_with(
            reason="Member did not type accept during server verification"
        )
        self.member.add_roles.assert_not_awaited()
        self.assertEqual(query.await_count, 2)

    async def test_accept_assigns_verified_role_instead_of_kicking(self):
        self.message.content = "  ACCEPT  "
        with patch.object(admin_module, "get_settings", new=AsyncMock(return_value=self.settings)), \
                patch.object(admin_module, "get_service_client", return_value=self.client), \
                patch.object(admin_module, "query", new=AsyncMock(side_effect=[self.pending, Mock()])):
            await self.admin.on_message(self.message)

        self.member.kick.assert_not_awaited()
        self.member.add_roles.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
