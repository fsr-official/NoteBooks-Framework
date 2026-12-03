import unittest

from channel_policy import command_channel_allowed, command_channel_hint


class CommandChannelPolicyTests(unittest.TestCase):
    def setUp(self):
        self.settings = {
            "bot_commands_channel_id": 100,
            "study_support_channel_id": 200,
        }

    def test_ai_question_is_only_allowed_in_configured_study_forum_or_its_threads(self):
        self.assertTrue(command_channel_allowed("ask", 200, None, self.settings))
        self.assertTrue(command_channel_allowed("ask", 201, 200, self.settings))
        self.assertFalse(command_channel_allowed("ask", 100, None, self.settings))
        self.assertFalse(command_channel_allowed("ask", 300, None, self.settings))

    def test_other_commands_are_only_allowed_in_bot_commands_channel(self):
        self.assertTrue(command_channel_allowed("weather", 100, None, self.settings))
        self.assertFalse(command_channel_allowed("weather", 200, None, self.settings))
        self.assertFalse(command_channel_allowed("weather", 101, 100, self.settings))

    def test_server_configuration_can_be_run_before_channels_are_set(self):
        self.assertTrue(command_channel_allowed("config bot-channel", 300, None, {}))
        self.assertFalse(command_channel_allowed("help", 300, None, {}))

    def test_denial_hints_point_to_the_correct_setup_or_channel(self):
        self.assertEqual(
            command_channel_hint("ask", self.settings),
            "Use `/ask` in <#200>.",
        )
        self.assertEqual(
            command_channel_hint("help", self.settings),
            "Use bot commands in <#100>.",
        )


if __name__ == "__main__":
    unittest.main()
