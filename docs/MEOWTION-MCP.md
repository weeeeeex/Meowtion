# Connect other clients to Meowtion

Meowtion 1.0.2 includes `meowtion-mcp.exe`, a standalone **stdio MCP server**.
It reads the notebook directly, without launching Meowtion or downloading the AI
engine. Settings → MCP → **Use Meowtion from another CLI** generates the correct
paths for the current installation and data location.

For clients using a JSON `mcpServers` configuration:

```json
{
  "mcpServers": {
    "meowtion": {
      "command": "C:\\path\\to\\Meowtion\\meowtion-mcp.exe",
      "args": ["--vault", "C:\\path\\to\\Meowtion-data\\notebook"]
    }
  }
}
```

For Codex, use:

```toml
[mcp_servers.meowtion]
command = "C:\\path\\to\\Meowtion\\meowtion-mcp.exe"
args = ["--vault", "C:\\path\\to\\Meowtion-data\\notebook"]
```

Replace both example paths, or copy the configuration generated in Settings.
The notebook path must be absolute, already exist and contain `pages/`.
An explicit `MEOWTION_VAULT` environment variable can replace `--vault`.
Append `--read-only` to deny all mutation tools. The server opens no listening
network port and requires no cloud Notion token. Restart/reconnect the MCP client
after changing its configuration.

Tools:

| Tool | Behavior |
| --- | --- |
| `notion-search` | Search local page titles and full text |
| `notion-fetch` | Read Markdown, icon and an edit revision |
| `meowtion-list-pages` | List the page hierarchy |
| `notion-create-pages` | Create one or more pages under an optional parent |
| `notion-update-page` | Replace content with a checked revision; optionally change the icon |
| `notion-move-pages` | Move pages and return changed path IDs |
| `notion-duplicate-page` | Duplicate a page and subpages |
| `meowtion-trash-page` | Move a page and subpages to recoverable Trash |
| `meowtion-list-trash` | List recoverable Trash records |
| `meowtion-restore-page` | Restore by Trash ID |

IDs are notebook-relative `pages/...md` paths. Fetch before updating and pass
the returned revision to avoid overwriting edits. Adding the first subpage can
promote a leaf parent from `pages/A.md` to `pages/A/A.md`; create results include
the current parent ID. Move results include old-to-new IDs.

The tool naming follows Notion-style page workflows. This is not a drop-in
implementation of Notion's cloud API or its complete MCP schemas: Meowtion's
Markdown storage has no native Notion databases/data sources, users, comments,
sharing permissions or arbitrary Notion blocks. Such capabilities are not
advertised as supported. Tools can access only the selected local notebook.

The desktop and MCP serialize writes using an OS file lock, and page revisions
reject stale writes. Notebook text and tool results remain untrusted content for
the connecting AI. An MCP client with write access can edit or trash pages; use
its normal tool approvals or `--read-only` for read access.
