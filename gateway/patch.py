"""Produce a reviewed candidate without modifying the installed LiteLLM file."""
import json
import sys
from pathlib import Path

if __name__ == "__main__":
    source, config, output = map(Path, sys.argv[1:])
    settings = json.loads(config.read_text())
    assert set(settings) == {"issuer", "audience", "server_id", "signing_file"}
    assert settings["audience"].startswith("https://") and settings["audience"].endswith("/mcp/machine")
    marker = "        record_auth_resolution(server.server_id, AuthResolution.unresolved)\n"
    code = source.read_text()
    assert code.count(marker) == 1 and "bookstack_authorization" not in code
    hook = f"""        if server.server_id == {settings['server_id']!r}:
            mcp_auth_header = await bookstack_authorization(user_api_key_auth, server, {settings!r})
            extra_headers = None
            subject_token = None
"""
    code = code.replace(marker, hook + marker)
    code += "\n\n" + Path(__file__).with_name("bookstack.py").read_text()
    compile(code, str(output), "exec")
    with output.open("x") as f:
        f.write(code)
