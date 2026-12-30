# Remove Meowtion or reset its data

Quit Meowtion from its tray first. Open **Uninstall Meowtion.exe** in the installed app folder, **Uninstall Meowtion** in Start, or **Windows Settings → Apps → Meowtion → Uninstall**. The native window uses the same controls as Setup. On the **Uninstall** tab, select an option and choose **Continue**. For either data removal option, review the listed folders and check **I understand this is permanent** to enable **Delete data**. Cancel leaves the app and data in place.

| Choice | Application | Notebook and local AI data |
| --- | --- | --- |
| App only (initial selection) | Uninstalled | Kept |
| App and data | Uninstalled | Permanently deleted after confirmation |
| Data only | Kept | Permanently deleted after confirmation; fresh default notebook next launch |

The confirmation lists the exact recognized data folders and file count. Review them and back up first. Data includes pages, attachments, chat history, settings, provider/MCP credentials and isolated engine history/cache. The uninstaller checks the active data root, default root, installer's initial root and the most recently recorded relocation recovery root. It refuses links/junctions, unrelated top-level items and unrecognized nonempty folders. If a folder is unavailable or unsafe, reconnect/review it rather than forcing removal. Running Meowtion is not killed automatically.

**App and data** removes the registered application before deleting data; failed/cancelled app removal keeps data. If data removal itself fails, some confirmed data may remain and an error is shown. Manual/older backups, incomplete `.meowtion-moving-*` staging directories, other applications, shared OpenCode settings and cloud Notion pages are not discovered or erased. Local key deletion does not revoke keys with providers.

Confirmed data deletion resets location pointers/records. A zero-byte exclusive lock file can remain in `%LOCALAPPDATA%\Meowtion-Location`. A copied temporary uninstaller executable can remain in Windows' temporary directory; it contains no notebook data. This is ordinary file deletion, not secure physical-media sanitization or deletion of Windows/cloud backups.

The EXE uninstaller checks the installation record, application manifest and file hashes before removal. It refuses unexpected or modified files and leaves customized shortcuts in place. Keep personal files and setup downloads outside the program directory. A standalone ZIP has no application registration: remove its extracted program folder manually. Use the registered installation's own uninstaller when switching from an older MSI. Choose **Uninstall app only** to keep your notebook.

# Compact an AI chat

Send **`/compact`** in an existing chat. The composer menu also includes **Compact chat context**. This invokes the bundled engine's manual ACP compaction, not an ordinary summarization prompt. It uses the selected provider and may incur normal API charges. Pages and visible chat history are kept. A matching live completion confirms success; failed, cancelled or unconfirmed operations do not claim success. Compaction is not data erasure.

An empty chat, or a chat already compacted with no newer conversation, may have nothing to compact. Send a normal message before retrying. If the provider cannot produce a valid compaction summary, the engine reports failure rather than replacing context with an invalid summary.
