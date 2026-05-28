# Paper Vault Overview

Paper Vault is a file-based reference manager for researchers.

Design goals:

- Keep metadata in plain `.bib` files.
- Keep files as plain files under each paper directory.
- Query directly from files without a database.
- Support import/export for interoperability with other reference managers.

Directory model:

```text
data/
└── papers/
    └── <citekey>/
        ├── meta.bib
        └── files/
            ├── fulltext.pdf
            └── notes.md
```
