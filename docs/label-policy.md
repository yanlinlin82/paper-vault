# Label Policy

Labels are the sidebar tree. A tree stays browsable only while new nodes keep
the shape of the existing ones, so the store needs an answer to one question:

> May this name become a label?

Before this policy the answer was always *yes*: an inbox rule, a CLI call or an
import script could mint any string. The damage comes in a few recurring shapes:

| Symptom | Why it hurts |
|---|---|
| An import batch id (`imported-20260614`) applied to every paper of one run | Records *when* a paper arrived, which is a filter the UI already has |
| Year or date labels (`<year>`, `By-Date/<date>`) | A date is a filter, not a category |
| Roots minted by inbox rules (`keyword-*`, `author-*`, `journal-*`) | A rule target is a reference; creating it turns one stale rule into a permanent root |
| Status words (`Important`, `Favorites`, `TODO`) | `set_star` already covers read and priority state |
| One leaf name repeated under several parents | The same concept fragments across the tree |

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
  "roots": ["1-Work", "2-Reading", "3-Archive"],
  "max_depth": 4,
  "max_length": 120,
  "rule_roots": ["3-Archive"],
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

## Keeping a tree browsable

The policy enforces limits; these principles keep the tree usable within them.
Any concrete shape (how many roots, which axes) is a user's own decision, not
the policy's:

1. Labels never encode year, date, import batch, journal name or read status.
2. Depth stays small; a parent with more than ~12 children gets a level, not a number.
3. One numbering scheme, applied consistently: digits plus a separator, never a spaced dash.
4. One concept in one place; duplicate leaf names are merged.
5. A leaf with very few papers is merged into its parent.
6. Auto-created labels only ever land under the `rule_roots` you allow.

## Two stores follow a rename

Inbox rules live in the `rules` table of `inbox.db`; `rules.json` is legacy and
is read once, when an empty library is migrated.

- `rename_label` rewrites `rules.label_name` for the label and its descendants,
  and follows the rename into `label_policy.json` (`roots`, `rule_roots`) — a
  renamed root otherwise blocks every new label under it.
- `delete_label` clears the label target of rules that used the deleted label
  and keeps the rule itself, so a saved query is not destroyed and the deleted
  name is not re-created at add-to-library time.
- Both follow-ups run after `labels.json` is written and are best effort: a
  failure is logged, and `labels.json` stays authoritative.

## Not covered yet

- `scripts/import-zotero.py` still writes `labels.json` itself. Re-running it
  on a fresh Zotero export re-introduces the old collection tree; filter the
  export, or port the script to `LabelManager`.
- There is no `labels audit` yet. Intended checks: policy violations, labels
  with 0 papers, duplicate leaf names, stale `rules.label_name`, orphan
  `paper_labels` entries.
- The UI rule editor still offers a free-text label field; a 400 now explains
  the problem and suggests close matches, but a combobox would be better.
