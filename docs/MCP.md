# MCP tool servers

Open **Settings → MCP**, choose **Add server**, and enter a name and connection. Alternatively, type `/mcp` in AI chat and press Enter to open the same page. The command is handled locally, not sent to a model, and can also be selected from slash autocomplete or Chat actions → MCP servers.

The quick tour also offers **Configure MCP**. Closing configuration returns to the same tour step; **Skip for now** continues without configuring or enabling a server.

**Set up with JSON → Copy JSON** copies a setup guide for OpenCode or another assistant to transfer/install requested servers. It includes the app's config destination and safe examples, not saved credentials or server definitions. Installation and reading another app's config require your permission.

## Connections

- **Remote HTTP:** an absolute Streamable HTTP MCP URL. Use HTTPS, or HTTP for localhost. Embedded URL credentials, query strings and fragments are rejected. Optional request headers are a JSON string map, for example `{ "Authorization": "Bearer {env:MY_MCP_KEY}" }`. Public and header-authenticated servers are supported. Interactive OAuth sign-in and legacy SSE-only endpoints are not supported by the settings connection checker.
- **Local command:** an already installed executable plus one argument per line. A path with spaces is one argument and needs no quotes. Arguments are not shell expressions. Optional environment variables are a JSON string map. Meowtion does not download or install the server or a runtime for it. Its actual AI-engine working directory is the notebook; the checker uses a separate check working area and isolated home.

Set any referenced environment variables before starting Meowtion. Only explicitly referenced variables are inherited by the AI engine. Treat local executables as programs running with your Windows account, not sandboxed notebook extensions.

## Enable, check, edit, remove

New servers start **disabled**. Their switches are saved for your Windows user. Enabling makes a server available on the next AI activity; disabling removes it from subsequent worker connections. Changes are blocked while an AI reply is active. Existing chat transcripts are retained and sessions resume on the new worker.

**Check connection** explicitly launches/contacts that server even while disabled. It performs initialization and paginated tool listing, never `tools/call`, sampling, elicitation or filesystem requests. A successful result is a past connection check, **not** a claim that the AI engine is currently connected or that a provider successfully used a tool. Checks time out after 15 seconds; temporary HTTP sessions are closed and Windows local-check processes and descendants are terminated on cancellation. Some startup failures have no tool list even when an engine could connect with different server options.

Edit changes saved app-owned definitions. Remove requires confirmation and removes the definition and switch, not the installed server program. Definitions in this app's optional `config/opencode.json` under `mcp.servers` also appear and can be switched on/off; edit/remove those in that explicit file. Other applications' global profiles are not scanned. All settings-list connection details remain local; app-added definitions are stored in `desktop/mcp.dpapi` using Windows DPAPI.

## Permissions

MCP uses the existing chat access level: **Read only** blocks calls; **Ask first** asks for each call; **Only Safe** and **Auto approve** allow calls automatically. The existing notebook read/edit and external-directory boundaries remain in the worker configuration. Those boundaries are not a sandbox for an external program: tools can send data or cause side effects beyond your notebook. Install and enable only trusted servers.

## Runtime and verification

The separate bundled OpenCode engine is required for AI use; the desktop executable and connection checker can run without it. MCP definitions are passed using native V2 `mcp.servers` configuration with `disabled` switches. OpenCode owns actual tool execution through the existing ACP permission flow. The settings checker speaks legacy MCP initialization over stdio or Streamable HTTP (JSON and SSE response bodies), with protocol revisions through 2025-11-25.

References: [OpenCode MCP](https://opencode.ai/docs/mcp-servers), [permissions](https://opencode.ai/docs/permissions), and [ACP](https://opencode.ai/docs/cli/acp/). Engine/provider interoperability must be checked against the exact bundled engine before publishing.


## Use Meowtion from other clients

The standalone server is documented in [MEOWTION-MCP.md](MEOWTION-MCP.md). Settings → MCP generates JSON and Codex configurations for the selected notebook. It runs without the desktop app or AI engine.
