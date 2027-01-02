# Privacy

This distribution starts with a generic Welcome page and generic notebook instructions. It includes no author notebook, chat history, imported documents, screenshots, private emoji pack, credentials, key store, account configuration or personalized provider endpoints.

## Local storage

Data defaults to `%LOCALAPPDATA%\Meowtion`, not beside the installed executable. Setup and **Settings → Storage** can select another data folder. A move closes the app, copies and verifies all data, then restarts; the old folder remains as a recovery copy and may still contain sensitive information. The per-user `HKCU\Software\weex\Meowtion\DataRoot` pointer and small `%LOCALAPPDATA%\Meowtion-Location` relocation controls remain separate. Notes and attachments are ordinary files. Conversations, the embedded WebView profile, settings and engine caches may contain sensitive information. **App only** uninstall keeps data and location settings. Setup stores application paths, version and package hashes in the current user registry. During an update it temporarily stages program files beside the application and keeps a recovery record in the location controls folder. The native uninstaller also offers **app and data** and **data only**: these permanently delete only the recognized data folders listed in a separate confirmation and reset location settings. Older/manual backups, incomplete relocation staging folders and cloud pages are not discovered or erased. Back up first; deleting local keys does not revoke them with providers.

Provider keys entered with **Add provider** are protected with Windows DPAPI for the current Windows user. They are not displayed back to the frontend as plaintext. This is not whole-notebook encryption and does not protect against other software running as your Windows account. Advanced JSON may contain plaintext secrets if you put them there; prefer the app's key store or an explicit environment-variable reference.

MCP definitions, headers, environment variables and enable switches added in **Settings → MCP** are separately DPAPI-protected in `desktop/mcp.dpapi`. The list view does not return connection details; opening Edit reads that server's saved definition into the settings form. Prefer `{env:NAME}` references to literal credentials. These settings and any explicitly referenced values are passed to the isolated AI engine when needed; optional diagnostic wire logs may expose configuration.

## AI and network access

Google Noto 3D page-emoji artwork is bundled locally as lossless WebP images. Browsing emoji does not contact an emoji CDN.

**Settings → Update** stores the check frequency and last successful check locally. The default channel is [Meowtion Releases](https://github.com/weeeeeex/Meowtion/releases). Meowtion requests the latest stable release from the GitHub API without signing in. GitHub receives your IP address, app version and normal HTTPS metadata. Notes, API keys and account credentials are excluded. Select **Never** to disable scheduled checks. Downloads require a click and use `%LOCALAPPDATA%\Meowtion-Location\Updates`. Installation requires a second click. The Releases button opens your browser, which may already be signed in.

AI is optional. When you invoke it, your selected provider receives your messages, selected instructions, current-page context and any note/tool content used to answer. The provider's own privacy terms and charges apply. The app does not include an author-hosted proxy or shared author credentials.

Manual **`/compact`** uses the engine's compaction operation and the selected provider, so normal provider privacy terms and charges apply. It summarizes model context rather than deleting pages or the visible chat history; it is not a privacy-erasure command.

The bundled engine uses a dedicated profile and does not inherit all environment variables or automatically import the Windows user's external OpenCode configuration, Claude profile or ancestor project configuration. Advanced `{env:NAME}` references opt in to that named variable. Home-relative secret-file paths refer to the isolated AI home, not the user's normal home. OS-managed policies are not bypassed.

Model-catalog fetching and automatic engine updating are disabled in the child launch. The engine may still perform provider-specific network operations when configured; this document is not a guarantee of zero network traffic. WebView2 is a Microsoft runtime with its own maintenance and privacy behavior. Dragging a web attachment into the notebook can download that attachment.

MCP is optional and no servers are automatically installed or imported from another app. Saving a new server leaves it disabled. Enabling a server allows the engine to connect on subsequent AI activity. An explicit **Check connection** also starts the saved local command or contacts the saved HTTP endpoint, even if disabled, to initialize and list tools; it does not invoke tools. Local programs run with your Windows account's authority, not in a security sandbox, and may themselves access files or the network during startup. Remote services receive connection metadata, configured headers and any arguments/content sent by a tool call. Read only blocks MCP calls; Ask first requests approval; Only Safe and Auto approve allow calls automatically. Notebook file permissions cannot constrain what an external tool does. The server's own privacy terms and charges apply.

Normal launches do not enable remote debugging or ACP wire logs. The explicitly enabled `NOTIONIFY_ACP_LOG` diagnostic records can contain prompts, file contents and configuration details; treat them as secret and never publish them. Test launches are for disposable profiles only.

## Publication safety

Use `scripts/package.ps1` rather than copying an installed folder. Do not publish `%LOCALAPPDATA%\Meowtion`, working vaults, test profiles, `.env` files, logs, `providers.dpapi`, `mcp.dpapi`, engine databases, signing keys or tokens. `.gitignore` is a safeguard, not proof that a folder contains no private information. Review and scan every release artifact.


AI engine downloads are optional and come from a pinned OpenCode GitHub release, verified by SHA-256 before installation. The engine is kept in the Meowtion data folder between application updates and can be removed in Settings → AI. Built-in web search and fetching do not require MCP: search queries are sent to the engine search service and requested page URLs to their hosts. Notes are not automatically uploaded by the search feature.
