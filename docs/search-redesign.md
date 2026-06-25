# Search & Filter UI Redesign

## Problem Analysis

The current `SearchBar` in the global header (above the tab bar) conflates three
distinct concerns into a single `searchQuery` string:

| Concern | How it works today | Issue |
|---------|-------------------|-------|
| **Label filtering** | User clicks a label in sidebar → `label:XXX` token embedded in search query string → parsed out and sent as `label` parameter to API | Label selection rendered as editable text in the search box; user can accidentally break the token. |
| **Full-text search** | Remaining text (`cleanQuery`) sent as `query` parameter → SQLite FTS5 server-side search | Every keystroke fires `goToPage(0)` → backend call. No distinction between "narrow current results" and "search all papers." |
| **List filtering** | Implicitly happens via backend search (no client-side filter) | Cannot filter the currently loaded page without another server round-trip. |

Additional issues:

- **Global placement.** The search bar sits above the tab bar and is visible in
  all views (library, inbox, trash, calendar), but search is only meaningful in
  the library view.
- **No explicit search trigger.** There is no Enter-to-search or Search button;
  every keystroke triggers a backend call. This is wasteful and gives the user
  no sense of control.
- **`label:XXX` as text.** The user does not "type" labels — they click them in
  the sidebar. Exposing the token as editable text in the search input invites
  accidental breakage.

## Proposed Design

### Core separation

Replace the single overloaded search bar with **three independent controls**,
each with a clear purpose:

```
┌─────────────────────────────────────────────────────────────┐
│  Toolbar                                                    │
│  [🔍 Filter list... (instant)]      [Search all papers] 🔎 │
│                                                             │
│  Active filters:  [ML ✕]  [2024 ✕]                         │
├─────────────────────────────────────────────────────────────┤
│  Paper List                                                  │
└─────────────────────────────────────────────────────────────┘
```

#### 1. Label / Year / Type filtering — Sidebar only (keep as-is)

- Clicking a label in the sidebar sets a **dedicated `filterLabel` state**
  (remove it from `searchQuery`).
- Year and type presets stay in the sidebar and remain separate states.
- Active filters are displayed as **removable chips** above the paper list
  (not as text in a search box).

This eliminates the `label:XXX` token entirely.

#### 2. Local quick-filter — new, in library area

- A compact text input with placeholder `Filter by title...`
- **Client-side only** — filters the *already loaded* `papers` array by
  `title` (case-insensitive substring match). No API call.
- Instant response as the user types.
- Cleared when switching views or tabs.
- Scope: the current page results only (no pagination interaction).
- CSS class: `library-local-filter`

#### 3. Full-text search — explicit, in library area

- A dedicated search trigger next to the local filter.
- Two possible UX patterns (pick one):

  **Option A: Search bar + Enter-to-search**
  ```
  [🔎 Search all papers... (press Enter)]  [Search]
  ```
  - Type query, press Enter or click button → fires `goToPage(0)` with
    `query` parameter → backend FTS5 search.
  - Keyboard shortcut: `Ctrl+F` focuses this input.
  - While searching, show spinner and "Searching..." text.
  - Results are paginated as normal.
  - Clear search with Escape or the clear button.

  **Option B: Search dialog** (more prominent)
  ```
  [🔍 Search] (button, opens overlay)
  ```
  - Click opens a dialog/overlay with a full search interface:
    - Text input for query
    - Optional filters (label, year, type)
    - Results preview with "View all results" link
  - Good for complex searches but heavier UX.

  **Recommendation: Option A** — lighter, stays in the flow.

### Visual placement

Move both controls from the global header into the **library view's top bar**,
which sits below the tab bar:

```
┌──────────────────────────────────────────────┐
│ Paper Vault                    [⚙️ Gear]    │ ← Header (simplified, no search)
├──────────────────────────────────────────────┤
│ [Library] [Paper A] [Paper B]               │ ← Tab bar
├──────┬───────────────────────────────────────┤
│      │ 🔍 Filter by title...   [Search] 🔎  │ ← Library toolbar
│Sidebar│                                      │
│      │ Active: [ML ✕]  [2024 ✕]             │
│      ├───────────────────────────────────────┤
│      │ Paper List (table)                    │
└──────┴───────────────────────────────────────┘
```

The global header no longer shows a search bar. The local filter and the
full-text search are only available in the library view.

### State changes

| State variable | Current | New |
|---|---|---|
| `searchQuery` | String holding both `label:XXX` and search text | **Removed** |
| `filterLabel` | Derived from `searchQuery` via `extractLabelFromQuery()` | **Dedicated state**, set by sidebar click |
| `fullTextQuery` | (implicit in `searchQuery` minus label token) | **New** `string` state, only set on Enter/click |
| `localFilter` | Does not exist | **New** `string` state for client-side title filter |

### Data flow

```
Sidebar click label
  → setFilterLabel("ML")          (separate state, no search query)

User types in local filter
  → setLocalFilter("transformer")
  → PaperList filters papers client-side by title match

User types in search + presses Enter
  → setFullTextQuery("attention mechanism")
  → goToPage(0) with query param → backend FTS5 search
```

All three can compose:

- Sidebar sets `filterLabel=ML` → papers scoped to ML label
- Local filter `transformer` → current page filtered to titles containing "transformer"
- Full-text search `attention` → backend returns papers matching "attention" under label ML

### Backend changes

Minimal. The `list_papers` API already accepts separate `query`, `label`,
`year`, `type`, etc. parameters. The frontend just needs to stop embedding
`label` inside `query`.

### Migration path

1. Introduce `filterLabel` as a dedicated state (separate from `searchQuery`).
2. Create local filter state and pass it to `PaperList` for client-side filtering.
3. Create full-text search state with Enter-to-search semantics.
4. Remove `label:XXX` token parsing from search (remove `extractLabelFromQuery`,
   `setLabelInQuery`, `encodeLabelForQuery`).
5. Move search UI from header to library toolbar.
6. Remove `searchQuery` state entirely.

## Alternative considered: Keep single bar, add mode switch

A simpler alternative would keep one search bar but add a visible mode toggle:

```
[🔍 Quick filter │ Search all]  [__________]
```

- "Quick filter" mode: local client-side filter, no API call.
- "Search all" mode: Enter to search, backend call.

This avoids moving UI but still resolves the `label:XXX` issue. However, it
doesn't address the **global placement** problem (search visible in inbox/trash)
and keeps the conceptual overload. The three-control separation is cleaner.
