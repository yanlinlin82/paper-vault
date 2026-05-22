# Paper Vault

一个面向科研场景的、纯文件级文献管理工具。

核心设计：

- 每篇文献一个目录。
- 每篇文献一个 `meta.bib` 存 BibTeX 元信息。
- 全文 PDF 与任意附件放在 `attachments/`。
- 不用数据库，直接在文件级做检索。
- 支持 BibTeX 导入和导出，便于和其他 reference manager 互通。

## Tech Stack

- Python 3.11+
- Typer CLI
- uv 管理运行

## Project Layout

```text
paper-vault/
├── docs/
├── scripts/
│   └── bashrc.sh
├── src/
│   └── paper_vault/
├── data/
│   └── papers/
└── pyproject.toml
```

单篇文献目录结构：

```text
data/papers/<citekey>/
├── meta.bib
└── attachments/
    ├── fulltext.pdf
    └── any-other-file.ext
```

## Quick Start

1. 安装依赖

```bash
uv sync
```

1. 初始化数据目录

```bash
uv run paper-vault init
```

## Basic Commands

新增一条文献（手动字段）：

```bash
uv run paper-vault add smith2024transformers \
  --title "Transformers for Scientific Discovery" \
  --author "Smith, John and Lee, Alice" \
  --year 2024 \
  --field journal="Nature Machine Intelligence" \
  --field doi="10.1000/example-doi"
```

导入一个 `.bib` 文件（可包含多条）：

```bash
uv run paper-vault import-bib references.bib
```

查看与检索：

```bash
uv run paper-vault list
uv run paper-vault show smith2024transformers
uv run paper-vault search transformers
uv run paper-vault search --author Smith --year 2024
```

添加附件（PDF/任意格式）：

```bash
uv run paper-vault attach smith2024transformers ./papers/smith2024.pdf
uv run paper-vault attach smith2024transformers ./notes/smith.md --name notes.md
```

导出筛选后的参考文献列表：

```bash
uv run paper-vault export-bib ./exports/related-work.bib --query transformers
uv run paper-vault export-bib ./exports/author-smith.bib --author Smith
uv run paper-vault export-bib ./exports/selected.bib --key smith2024transformers --key lee2023survey
```

## Bash Shortcuts (paper-xxx)

可直接 source 脚本：

```bash
source /work/Projects/Personal/paper-vault/scripts/bashrc.sh
```

也可以加入你的 `~/.bashrc`：

```bash
source /work/Projects/Personal/paper-vault/scripts/bashrc.sh
```

之后可使用：

```bash
paper-init
paper-add ...
paper-list
paper-show <citekey>
paper-search <query>
paper-attach <citekey> <file>
paper-import <file.bib>
paper-export <output.bib>
```

`paper-show` 与 `paper-attach` 支持基于已存 `citekey` 的 Bash Tab 补全。

## Data Location

默认数据目录：`data/`

可通过环境变量切换：

```bash
export PAPER_VAULT_DATA_DIR=/path/to/your/paper-data
```

## Docs

- `docs/overview.md`
- `docs/cli.md`
- `docs/development.md`
