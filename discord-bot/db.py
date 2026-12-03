import os
import asyncio
from supabase import create_client, Client

_service_client: Client = None


def get_service_client() -> Client:
    global _service_client
    if _service_client is None:
        supabase_url = os.environ.get("SUPABASE_URL")
        service_role_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
        if not supabase_url or not service_role_key:
            raise RuntimeError(
                "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY environment variables are not set."
            )
        _service_client = create_client(supabase_url, service_role_key)
    return _service_client


async def query(builder):
    """Run a Supabase query builder in a thread so it doesn't block the event loop."""
    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(None, builder.execute)


async def consume_discord_ai_quota(guild_id: int, user_id: int) -> bool:
    """Atomically consume the bot's independent daily AI allowance."""
    result = await query(
        get_service_client().rpc(
            "consume_discord_ai_quota",
            {"p_guild_id": guild_id, "p_user_id": user_id},
        )
    )
    if not isinstance(result.data, bool):
        raise RuntimeError("Discord AI quota function returned an invalid response.")
    return result.data
