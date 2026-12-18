"""Adapter for LiteLLM 1.103.2, called at MCP client creation (list and call)."""


async def bookstack_authorization(auth, server, settings):
    import hashlib
    import re
    import time
    import uuid
    from datetime import datetime, timezone
    from pathlib import Path

    import jwt
    from fastapi import HTTPException
    from litellm.proxy.proxy_server import prisma_client

    denied = HTTPException(403, "BookStack machine identity required")
    uid = getattr(auth, "user_id", None)
    key = getattr(auth, "api_key", None)
    if (
        not isinstance(uid, str)
        or not re.fullmatch(r"pc-td-[a-f0-9-]{36}", uid)
        or not isinstance(key, str)
        or server.server_id != settings["server_id"]
        or server.url != settings["audience"]
        or server.static_headers
        or server.authentication_token
        or server.auth_type != "authorization"
        or prisma_client is None
    ):
        raise denied
    digest = hashlib.sha256(key.encode()).hexdigest() if key.startswith("sk-") else key
    if not re.fullmatch("[a-f0-9]{64}", digest):
        raise denied
    # Re-read the authoritative record even on a gateway auth cache hit.
    db = prisma_client.db
    binding = await db.litellm_verificationtoken.find_unique(where={"token": digest})
    if (
        binding is None
        or binding.blocked
        or binding.user_id != uid
        or not binding.object_permission_id
        or (binding.expires is not None and binding.expires <= datetime.now(timezone.utc))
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
        or server.server_id not in (grant.mcp_servers or [])
    ):
        raise denied
    now = int(time.time())
    claims = {
        "iss": settings["issuer"],
        "aud": settings["audience"],
        "server": server.server_id,
        "sub": uid,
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
