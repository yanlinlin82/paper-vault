---
id: TASK-048
commit_title: Show derived venue in paper list and detail
item: REQ-016
status: merged
priority: P2
paths: frontend/src/paperListUtils.ts, frontend/src/components/PaperList.tsx, frontend/src/paperDetailUtils.ts, frontend/src/__tests__/paperListUtils.test.ts, frontend/src/__tests__/PaperList.test.tsx, frontend/src/__tests__/paperDetailUtils.test.ts, frontend/src/__tests__/PaperDetail.drafts.test.tsx
deps: -
verify: npm --prefix frontend run test -- paperListUtils paperDetailUtils PaperList
attempts: 1
branch: workloop/TASK-048
base: 96abd0355c6b4f414b95bb1c9c4111562a17da07
created: 2026-12-16
verified_sha: 7246f1cf8bf3
verdict: pass
verdict_sha: 7246f1cf8bf3
risk: T1
merged_sha: 749ead534cb7
---
## 目标

- In `frontend/src/paperListUtils.ts` add `export function paperVenue(paper: Paper): string` implementing the ordered rule: 1) `journal` (fallback `journaltitle`), 2) `booktitle`, 3) `eprint` as `<prefix>:<eprint>` with prefix `archiveprefix` → `eprinttype` → `arXiv`, normalizing `arxiv` (case-insensitive) to `arXiv`, 4) DOI starting `10.1101/` (case-insensitive) → URL contains `medrxiv` = `medRxiv`, else contains `biorxiv` = `bioRxiv`, else `bioRxiv/medRxiv`, 5) `howpublished`, 6) `publisher`, else `""`. Trim values and treat blank strings as missing. Read non-`Paper` fields via `paper as unknown as Record<string, unknown>`.
- In `frontend/src/paperListUtils.ts` change `COLUMNS` journal entry label from `Journal` to `Venue` (key stays `journal`).
- In `frontend/src/components/PaperList.tsx` replace `paper.journal ? truncateText(paper.journal, 40) : ""` with `truncateText(paperVenue(paper), 40)` (empty stays empty). Import `paperVenue`.
- In `frontend/src/paperDetailUtils.ts` change `KNOWN_FIELD_LABELS.journaltitle` to `"Venue"` and change the `buildMetaFields` display row to `["Venue", paperVenue(paper)]` (remove the old `paper.journal || extra.journaltitle` expression; import `paperVenue`).
- Leave the edit forms in `PaperDetail.tsx` unchanged (`journal` field, `Journal` label).
- Update existing tests: `paperDetailUtils.test.ts` expectations from `Journal` to `Venue`; add new tests named exactly as in AC mapping below. `PaperList.test.tsx` new test should emulate the existing ResizeObserver mock to set wrapper `clientWidth` wide enough (e.g. 1000) so the journal/Venue column is visible, assert header text `Venue`, and assert a preprint paper renders its derived venue (e.g. `arXiv:2401.12345`). `paperListUtils.test.ts` tests cover all rule branches. `PaperDetail.drafts.test.tsx` test opens the Edit tab and checks the field label `Journal` remains for the journal input/value.

## AC mapping
AC-1 → frontend/src/__tests__/paperListUtils.test.ts::paperVenue_picks_the_first_matching_venue_field
AC-2 → frontend/src/__tests__/paperListUtils.test.ts::paperVenue_formats_eprint_with_normalized_prefix
AC-3 → frontend/src/__tests__/paperListUtils.test.ts::paperVenue_maps_preprint_server_dois
AC-4 → frontend/src/__tests__/PaperList.test.tsx::renders_Venue_header_and_derived_cell
AC-5 → frontend/src/__tests__/paperDetailUtils.test.ts::buildMetaFields_shows_derived_Venue
AC-6 → frontend/src/__tests__/PaperDetail.drafts.test.tsx::edit_form_keeps_the_Journal_field_label

## 备注

- AC-1 test should cover precedence and fallbacks across journal/journaltitle/booktitle/eprint/DOI/howpublished/publisher plus blank values and empty result.
- AC-2 covers `archiveprefix` uppercase/lowercase normalization, `eprinttype` fallback, default `arXiv`, and non-arXiv prefix preserved.
- AC-3 covers `10.1101/` with medrxiv URL, biorxiv URL, neither URL (`bioRxiv/medRxiv`), and a non-`10.1101/` DOI falling through.
- AC-5 also keeps a `journaltitle`-only paper displaying under `Venue`; update/merge the existing "uses journaltitle when journal is absent" test accordingly.
- Do not change `SortColumn` union or sort key `journal`.