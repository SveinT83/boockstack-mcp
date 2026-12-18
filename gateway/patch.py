"""Produce a reviewed candidate without editing the installed LiteLLM file."""
import json
import sys
from pathlib import Path

if __name__ == "__main__":
    source, config, output = map(Path, sys.argv[1:])
    settings = json.loads(config.read_text())
    assert set(settings) == {"issuer", "audience", "server_id", "signing_file"}
    assert settings["audience"].startswith("https://") and settings["audience"].endswith("/mcp/machine")
    code = source.read_text()
    assert "bookstack_binding_digest" not in code
    marker = "        record_auth_resolution(server.server_id, AuthResolution.unresolved)\n"
    assert code.count(marker) == 1
    hook = """        bookstack_machine = bookstack_machine_route(user_api_key_auth, server, BOOKSTACK_MACHINE_SETTINGS)
        if bookstack_machine:
            mcp_auth_header = await bookstack_authorization(user_api_key_auth, server, BOOKSTACK_MACHINE_SETTINGS)
            # Copy only for this egress operation. Personal OAuth keeps using the registered server.
            server = server.model_copy(update={
                "url": BOOKSTACK_MACHINE_SETTINGS["audience"],
                "auth_type": MCPAuth.authorization,
                "oauth2_flow": None,
                "is_byok": False,
                "per_server_oauth_discovery": False,
                "upstream_token_header": None,
                "extra_headers": [],
                "static_headers": None,
                "authentication_token": None,
                "allow_sampling": False,
                "allow_elicitation": False,
            })
            extra_headers = None
            subject_token = None
"""
    code = code.replace(marker, hook + marker)
    # OAuth discovery reloads the shared registered server by ID. Skip that
    # lookup only for the authenticated machine's private, signed egress copy.
    begin = code.index("    async def _create_mcp_client(")
    end_client = code.index("\n    async def ", begin + 1)
    client = code[begin:end_client]
    discovery = "await self.ensure_oauth_metadata_discovered(server)"
    assert client.count(discovery) == 1
    client = client.replace(discovery, "server if bookstack_machine else " + discovery)
    code = code[:begin] + client + code[end_client:]
    preflight = "        spec: Final = to_server_spec(server)\n"
    start = code.index("    async def has_user_oauth_token(")
    end = code.index("\n    async def ", start + 1)
    section = code[start:end]
    assert section.count(preflight) == 1
    section = section.replace(preflight, """        if bookstack_machine_route(user_api_key_auth, server, BOOKSTACK_MACHINE_SETTINGS):
            await bookstack_binding_digest(user_api_key_auth, server, BOOKSTACK_MACHINE_SETTINGS)
            return True
""" + preflight)
    code = code[:start] + section + code[end:]
    helper = Path(__file__).with_name("bookstack.py").read_text()
    code += f"\n\nBOOKSTACK_MACHINE_SETTINGS = {settings!r}\n\n" + helper
    compile(code, str(output), "exec")
    with output.open("x") as f:
        f.write(code)
