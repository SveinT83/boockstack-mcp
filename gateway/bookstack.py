"""Signed BookStack machine requests from the authenticated LiteLLM principal."""

BOOKSTACK_READER_TOOLS = {
    "bookstack_connection_status",
    "bookstack_search",
    "bookstack_browse",
    "bookstack_read",
}


def bookstack_machine_route(auth, server, settings):
    import re

    uid = getattr(auth, "user_id", None)
    return (
        server.server_id == settings["server_id"]
        and isinstance(uid, str)
        and re.fullmatch(r"pc-td-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}", uid) is not None
    )


async def bookstack_binding_digest(auth, server, settings):
    import hashlib
    import re
    from datetime import datetime, timezone

    from fastapi import HTTPException
    from litellm.proxy.proxy_server import prisma_client

    denied = HTTPException(403, "BookStack machine identity required")
    if not bookstack_machine_route(auth, server, settings):
        raise denied
    uid = auth.user_id
    key = getattr(auth, "api_key", None)
    if (
        not isinstance(key, str)
        or server.url != settings["audience"].removesuffix("/machine")
        or server.allow_all_keys
        or server.auth_type != "oauth2"
        or prisma_client is None
    ):
        raise denied
    digest = hashlib.sha256(key.encode()).hexdigest() if key.startswith("sk-") else key
    if not re.fullmatch("[a-f0-9]{64}", digest):
        raise denied
    # Verify the live key even when gateway admission used a cached key record.
    db = prisma_client.db
    binding = await db.litellm_verificationtoken.find_unique(where={"token": digest})
    if (
        binding is None
        or binding.blocked
        or binding.user_id != uid
        or not binding.object_permission_id
        or binding.expires is None
        or binding.expires <= datetime.now(timezone.utc)
        or (binding.metadata or {}).get("purpose") != "bookstack-machine"
        or set(binding.allowed_routes or []) != {"/mcp"}
    ):
        raise denied
    grant = await db.litellm_objectpermissiontable.find_unique(
        where={"object_permission_id": binding.object_permission_id}
    )
    user = await db.litellm_usertable.find_unique(where={"user_id": uid})
    if (
        user is None
        or getattr(user, "blocked", False)
        or grant is None
        or grant.mcp_servers != [server.server_id]
        or grant.mcp_access_groups
        or (getattr(grant, "mcp_toolsets", None) or [])
    ):
        raise denied
    permissions = grant.mcp_tool_permissions or {}
    tools = set(permissions.get(server.server_id) or [])
    if set(permissions) != {server.server_id} or not tools or not tools <= BOOKSTACK_READER_TOOLS:
        raise denied
    return digest


async def bookstack_authorization(auth, server, settings):
    import time
    import uuid
    from pathlib import Path

    import jwt

    digest = await bookstack_binding_digest(auth, server, settings)
    now = int(time.time())
    claims = {
        "iss": settings["issuer"],
        "aud": settings["audience"],
        "server": server.server_id,
        "sub": auth.user_id,
        "key_hash": digest,
        "iat": now,
        "exp": now + 30,
        "jti": str(uuid.uuid4()),
    }
    return "Bearer " + jwt.encode(
        claims,
        Path(settings["signing_file"]).read_bytes(),
        algorithm="EdDSA",
        headers={"typ": "bookstack-machine+jwt"},
    )
