"""Channel routing policy for public bot commands."""


def command_channel_allowed(
    command_name: str,
    channel_id: int | None,
    parent_channel_id: int | None,
    settings: dict,
) -> bool:
    if command_name.startswith("config "):
        return True

    if command_name == "ask":
        study_channel_id = settings.get("study_support_channel_id")
        return bool(
            study_channel_id
            and (channel_id == study_channel_id or parent_channel_id == study_channel_id)
        )

    bot_channel_id = settings.get("bot_commands_channel_id")
    return bool(bot_channel_id and channel_id == bot_channel_id)


def command_channel_hint(command_name: str, settings: dict) -> str:
    if command_name.startswith("config "):
        return ""
    if command_name == "ask":
        if settings.get("study_support_channel_id"):
            return f"Use `/ask` in <#{settings['study_support_channel_id']}>."
        return "A moderator must set the study forum with `/config study-support` first."
    if settings.get("bot_commands_channel_id"):
        return f"Use bot commands in <#{settings['bot_commands_channel_id']}>."
    return "A moderator must set the bot command channel with `/config bot-channel` first."
