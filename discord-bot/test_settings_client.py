import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import utils


class GuildSettingsClientTests(unittest.IsolatedAsyncioTestCase):
    async def test_updates_and_reads_settings_with_service_role_client(self):
        client = Mock()
        table = Mock()
        builder = Mock()
        client.table.return_value = table
        table.upsert.return_value = builder
        table.select.return_value = builder
        builder.eq.return_value = builder

        with (
            patch.object(utils, "get_service_client", return_value=client) as service_client,
            patch.object(utils, "query", new=AsyncMock(
                return_value=SimpleNamespace(
                    data=[{"guild_id": 123, "bot_commands_channel_id": 456}]
                )
            )) as query,
        ):
            settings = await utils.update_settings(123, bot_commands_channel_id=456)

        self.assertEqual(settings["bot_commands_channel_id"], 456)
        self.assertEqual(service_client.call_count, 2)
        self.assertEqual(query.await_count, 2)
        self.assertEqual(client.table.call_args_list, [unittest.mock.call("guild_settings")] * 2)


if __name__ == "__main__":
    unittest.main()
