### Installation

| Platform | File | Command |
|---|---|---|
| Debian / Ubuntu | `paper-vault_*.deb` | `sudo apt install ./paper-vault_*.deb` |
| macOS | `Paper.Vault-*.zip` | unzip and drag the app to Applications |

### Requirements

The packages bundle Electron and the backend sources, but no Python environment. On first launch the app uses `uv` to sync the backend dependencies into its data directory:

- `uv` must be installed and on `PATH` on the target machine;
- the first launch needs network access, later launches work offline;
- the macOS build is unsigned, so allow it under System Settings -> Privacy & Security.
