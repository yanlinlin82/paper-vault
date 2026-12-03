# Label Policy

Labels are the sidebar tree. A tree stays browsable only while new nodes keep
the shape of the existing ones, so the store needs an answer to one question:

> May this name become a label?

Before this policy the answer was always *yes*. An inbox rule, a CLI call or an
import script could mint any string, and that is how a 30k-paper library ended
up with 1212 labels of which 67% carried no classification at all:

| Symptom | Size in one real library |
|---|---|
| `8-Others/imported-20260614` — batch id from one import run, applied to every paper | 30455 papers |
| `9-Archived/<year>` and `By-Date/<date>` — a date is a *filter*, not a label | 233 + 265 labels, 17k papers |
| `keyword-DL`, `author-*`, `journal-*` — roots minted by inbox rules | 77 rules, 11 roots survived |
| Status words (`1-Important`, `Favorites`, `TODO`) — `set_star` already exists | 295 labels |
| 45 leaf names repeated under different parents (`TMB` ×3, `Methylation` ×3) | unique concepts fragmented |

## Where labels can be created

| Entry point | Behaviour |
|---|---|
| `POST /api/labels`, `labels create` (CLI), `create_label` (MCP) | Creates after policy validation; a violation returns 400 with the reason |
| Inbox **rule** create/update | The target must already exist and must sit under `rule_roots` (when set). Rules *reference* labels; they never create them |
| Inbox **entry** labels (`PUT /inbox/entries/{id}/labels`) | Every label must already exist; unknown names are rejected |
| **Add to library** | Applies only labels that exist. The rest come back in `skipped_labels`, are logged, and stay on the entry so the decision can be replayed. No label is created here |
| `POST /api/labels/rename` | The target is validated; on success the rename is followed into `inbox.db` rules (including descendants) |
| `scripts/import-zotero.py` | **Still writes `labels.json` directly.** It is a deliberate, user-run bulk tool; see "Not covered yet" |

Reference-only rules are the important part. Auto-creating a rule's target is
how one stale rule becomes a permanent root label, and it would silently undo
any cleanup: rename a label, and the next add re-creates the old path.

## Policy file

Optional `<data>/label_policy.json`. Missing or malformed → the defaults below
(+ an error log); the file can never break the store. Unknown keys are ignored;
invalid values fall back to the default for that key.

```json
{
  "roots": ["1-project", "2-topic", "3-type", "4-source", "0-inbox"],
  "max_depth": 4,
  "max_length": 120,
  "rule_roots": ["3-type", "4-source"],
  "forbid_leaf": ["^\\d{4}([-_]\\d{2}){0,2}$", "^\\d{8}$", "^imported[-_]\\d"]
}
```

| Key | Default | Meaning |
|---|---|---|
| `roots` | `[]` (any root) | Allowed first segment for a **new** label |
| `max_depth` | `4` | Segment count limit for a **new** label |
| `max_length` | `120` | Character limit |
| `rule_roots` | `[]` (any root) | Where an inbox rule may point. Rules see metadata only, so they can decide *type* and *source* but never *project* or *topic* |
| `forbid_leaf` | date / 8-digit date / `imported-*` patterns | Regexes tested against the **last** segment |

Design details worth knowing:

- **Only new names are validated.** Existing labels keep working: they can
  still be applied to papers and renamed. A migration is not blocked by the
  policy that will apply afterwards. The one exception is a **rule** target:
  its path is re-validated even when the label already exists, so a legacy
  `9-Archived/2021` cannot be wired to a new rule.
- **Only the leaf is pattern-checked.** An existing parent may legitimately
  contain a date or a spaced dash (`8-Collections/Author - China`); a new child
  under such a parent must still be allowed.
- **Renames may keep a legacy depth.** A target that does not *increase* depth
  is accepted even when the tree is already deeper than `max_depth`, so a
  ten-level imported branch stays editable while it is reorganised.
- **Validation is in `LabelManager`**, not only in the REST layer, so a CLI or
  script call cannot bypass it.

## Recommended target shape

Five orthogonal axes, nothing else:

```
0-inbox                          # staging only, ≤2 levels, emptied regularly
1-project/<project>              # flat; no "1-Current", no year labels
2-topic/<domain>/<method>        # the single topic tree, ≤3 levels
3-type/<review|guideline|book|dataset|protocol|preprint>
4-source/<author|journal|institution|series>   # the only axis rules may target
```

Rules of thumb that keep it stable:

1. Labels never encode year, date, import batch, journal name or read status.
2. Depth ≤ 4; a parent with more than ~12 children gets a level, not a number.
3. One numbering scheme (two digits, `-`, no `" - "`); one concept in one place.
4. A leaf with fewer than ~3 papers is merged into its parent.
5. Auto-created labels only ever land under `3-type/**` or `4-source/**`.

## Not covered yet

- `scripts/import-zotero.py` still writes `labels.json` itself. Re-running it
  on a fresh Zotero export re-introduces the old collection tree; filter the
  export, or port the script to `LabelManager`.
- There is no `labels audit` yet. Intended checks: policy violations, labels
  with 0 papers, duplicate leaf names, stale `rules.label_name`, orphan
  `paper_labels` entries.
- The UI rule editor still offers a free-text label field; a 400 now explains
  the problem and suggests close matches, but a combobox would be better.
