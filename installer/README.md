# Native Meowtion Setup for Windows x64

Build the desktop, setup and uninstall executables with `scripts/build.ps1` from the source root. Run `scripts/package.ps1` as described in the main README. Python 3.11+ assembles the verified payload and native program into a single installer. To package an existing clean stage explicitly:

```powershell
python -B installer/build_exe.py --setup notebook/target/release/meowtion-setup.exe --stage artifacts/Meowtion-1.0.0-windows-x64 --output artifacts/Meowtion-1.0.0-x64.exe --report artifacts/installer-check.json
```

Use a new output path. Distribute the assembled `Meowtion-1.0.0-x64.exe` with its companion source archive. The smaller build output `meowtion-setup.exe` has no payload. Running the assembled EXE with `--verify-package` checks its own integrity and required entries without UI, extraction or registration. An exit status of 0 indicates success. To test a full disposable extraction, set `MEOWTION_TEST_EXE` to the assembled EXE's absolute path before `cargo test --locked` in `notebook/`. To exercise an upgrade as well, set `MEOWTION_TEST_PREVIOUS` to the original 0.2.9 EXE. The test uses a disposable directory and in-memory registration.

## Installation and recovery

- `setup_main.rs` detects the old MSI product record and directs its owner to the existing app-only uninstaller. The user controls removal separately. Meowtion Setup remembers the previous locations in memory and refuses to overwrite an MSI or a nonempty destination. Back up first. If prompted by the old MSI, complete its removal or rollback before continuing. The EXE never launches Windows Installer or writes to its rollback folders.
- `install_store.rs` registers the app under the current user's Windows Uninstall key, stores the version, paths and manifest hash in `Software\weex\Meowtion\Installer`, and uses Windows Shell links in the current user's Programs folder. The existing `DataRoot` takes precedence over the initial preference. Never store notebooks in the program folder.
- `install_files.rs` bounds extracted sizes, rejects unsafe names and links, and checks files against `FILES.json`. `install_transaction.rs` stages on the same volume as the program. Under the app's exclusive lock, it records the transaction in `%LOCALAPPDATA%\Meowtion-Location`, renames the old app into a temporary sibling, moves the verified replacement into place, then records completion. Cleanup is restricted to verified files. Changed files may require manual review. An interruption during initial extraction can leave an unused `.meowtion-setup-*` folder. Keep recovery folders in place while a transaction is pending. Reopen the EXE to recover an interrupted swap.
- Manual upgrades offer **Update** and **Cancel**. The in-app `--update` handoff expects a newer verified installer in Meowtion's update cache and waits for the app to close. No background service, startup entry, scheduled task or administrator approval is required for writable user locations.

## Next release

Keep the setup identifier and record format compatible. Update the Cargo, frontend, Tauri, Settings, version-test and packaging references together. Build one package for each release version. The current format ends in a ZIP comment containing the product identifier, version and SHA-256 of the preceding bytes. It is unsigned. Adding an Authenticode signature changes this layout; update the reader and signing pipeline together and test backwards compatibility before changing it. The digest detects corruption and does not establish publisher identity. See `docs/PUBLISHING.md`.
