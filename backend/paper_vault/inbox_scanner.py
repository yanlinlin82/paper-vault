"""PubMed XML scanning engine for the Inbox feature.

Scans PubMed XML (.gz) files from a local data directory, matches articles
against user-defined inbox rules, and creates inbox entries.

Architecture
------------
- Uses the same PubMed XML parsing logic as paper-tracker.
- Scans XML files under <pubmed_data_dir>/baseline/ and /updatefiles/.
- Deduplicates: if a scan_record already exists for a source, the file is
  skipped (already processed).
- Matches each article against all active inbox rules and creates/updates
  inbox_entries in the SQLite index.

Deduplication layers (docs/architecture.md):
1. Same PMID already in ``entries`` -> entry is updated in place, never
   duplicated (state like read/archived/added_to_library is preserved).
2. Paper already in the library (matched by PMID or normalized DOI) -> the
   new entry is skipped entirely (counted as ``skipped_in_library``).
3. Paper was ever trashed (matched by PMID or normalized DOI, from the
   ``excluded_ids`` blacklist plus the current trash directory) -> skipped
   (counted as ``skipped_excluded``).
4. Paper older than ``max_age_years`` (pub_year gate, 0 = disabled) ->
   skipped (counted as ``skipped_old``).
5. A rule only applies to files downloaded after the rule was created or
   last modified (``rule_cutoffs``), unless force_rescan is set. This keeps
   newly added or edited rules from re-matching the whole PubMed history
   and flooding the inbox with old papers.
"""

from __future__ import annotations

import os
import re
from datetime import datetime, timedelta

import lxml.etree as etree  # type: ignore[import-untyped]


def _rule_active_for_file(rule_cutoff: str | None, file_mtime: datetime) -> bool:
    """Whether a rule is allowed to match articles in a file with the given mtime.

    A rule with a non-empty cutoff (its created_at/updated_at) only applies
    to files downloaded after that moment. This prevents a newly created or
    edited rule from re-matching the entire PubMed history on the next fetch
    and flooding the inbox with old papers. An empty cutoff means the rule
    applies to all files (pre-existing rules).
    """
    if not rule_cutoff:
        return True
    try:
        cutoff = datetime.fromisoformat(rule_cutoff)
    except ValueError:
        return True
    if cutoff.tzinfo is not None:
        # Compare in local time to match naive file mtimes
        cutoff = cutoff.astimezone().replace(tzinfo=None)
    # 1-day buffer: files from the same day the rule was created still count
    return file_mtime >= cutoff - timedelta(days=1)


def get_file_modification_time(file_path: str) -> str:
    modification_time = os.path.getmtime(file_path)
    mod_time_dt = datetime.fromtimestamp(modification_time)
    return mod_time_dt.strftime("%Y%m%d")


def normalize_pubmed_root(pubmed_dir: str) -> str:
    pubmed_dir = os.path.abspath(pubmed_dir)
    base_name = os.path.basename(pubmed_dir.rstrip("/"))
    if base_name in {"baseline", "updatefiles"}:
        return os.path.dirname(pubmed_dir)
    return pubmed_dir


def _empty_result(*, skipped: bool = False, corrupt: bool = False) -> dict:
    """Build a no-op scan result for a file that was not processed.

    ``skipped`` marks a source that is missing or already recorded; ``corrupt``
    marks a source whose .xml.gz could not be parsed (e.g. a truncated
    download). Both keep the same key set as a normal scan result so callers
    (``scan_all``, the API's ``run_scan``) do not need to special-case them.
    """
    return {
        "total": 0,
        "matched": 0,
        "skipped": skipped,
        "skipped_in_library": 0,
        "skipped_excluded": 0,
        "skipped_old": 0,
        "cancelled": False,
        "corrupt": corrupt,
    }


def _log_corrupt_files(count: int, log: callable) -> None:
    """Emit a summary line when one or more source files could not be parsed."""
    if count:
        log(
            f"    {count} file(s) skipped as unreadable "
            f"(likely truncated downloads; re-download and verify the .md5)"
        )


def collect_xml_sources(
    pubmed_root: str,
    prefer: str = "updatefiles",
    latest_count: int = 0,
    since_days: int | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
) -> list[dict]:
    """Find XML source names under baseline/ and updatefiles/ directories.

    Args:
        pubmed_root: Root directory containing baseline/ and updatefiles/
        prefer: 'updatefiles' or 'baseline'
        latest_count: Number of latest XML files to scan (0 = all)
        since_days: Number of most recent XML files to scan (None = all).
            Unlike date_from/date_to (which filter by file mtime),
            since_days selects the N files with the highest sequence numbers
            (i.e. the most recently published PubMed update files).
        date_from: Include files modified on or after this date (YYYY-MM-DD)
        date_to: Include files modified on or before this date (YYYY-MM-DD)

    Returns list of dicts with keys: name (source name), path, mtime.
    """
    pubmed_root = normalize_pubmed_root(pubmed_root)
    candidates: list[dict] = []
    ordered_dirs = (
        ["updatefiles", "baseline"] if prefer == "updatefiles" else ["baseline", "updatefiles"]
    )

    for name in ordered_dirs:
        folder = os.path.join(pubmed_root, name)
        if os.path.isdir(folder):
            for item in sorted(os.listdir(folder)):
                if item.endswith(".xml.gz"):
                    full_path = os.path.join(folder, item)
                    stat = os.stat(full_path)
                    mtime = datetime.fromtimestamp(stat.st_mtime)
                    candidates.append(
                        {
                            "name": item.replace(".xml.gz", ""),
                            "path": full_path,
                            "mtime": mtime,
                        }
                    )

    # Apply date filters (date_from/date_to use mtime for custom range mode)
    if date_from:
        dt_from = datetime.strptime(date_from, "%Y-%m-%d")
        candidates = [c for c in candidates if c["mtime"].date() >= dt_from.date()]

    if date_to:
        dt_to = datetime.strptime(date_to, "%Y-%m-%d")
        # Include the entire end day
        candidates = [c for c in candidates if c["mtime"].date() <= dt_to.date()]

    # Deduplicate by name, keep the one with preferred dir
    seen: dict[str, dict] = {}
    for c in candidates:
        name = c["name"]
        if name not in seen:
            seen[name] = c
    candidates = list(seen.values())
    candidates.sort(key=lambda c: c["name"])

    # Truncate to N most recent files (sorted by name = sequential order)
    count = latest_count
    if since_days is not None and since_days > 0:
        count = since_days
    if count > 0:
        candidates = candidates[-count:]

    return candidates


class PaperInfo:
    """Parse and expose metadata from a single PubMed article XML node."""

    def __init__(self, xml_node: etree._Element | None = None) -> None:
        self.xml_node = xml_node
        self._title: str | None = None
        self._journal: str | None = None
        self._pub_date: str | None = None
        self._pub_year: int | None = None
        self._doi: str | None = None
        self._pmid: str | None = None
        self._authors: list[str] | None = None
        self._affiliations: list[str] | None = None
        self._abstract: str | None = None
        self._keywords: list[str] | None = None
        self._urls: list[str] | None = None
        self._language: str | None = None
        self._pmcid: str | None = None

    @property
    def title(self) -> str | None:
        if self._title is None and self.xml_node is not None:
            node_list = self.xml_node.xpath("MedlineCitation/Article/ArticleTitle")
            text: list[str] = []
            for node in node_list:
                for child in node.itertext(with_tail=True):
                    if isinstance(child, etree._Element):
                        text.append(etree.tostring(child, encoding="unicode", method="html"))
                    else:
                        text.append(child)
            self._title = "".join(text).rstrip(".")
        return self._title

    @property
    def journal(self) -> str | None:
        if self._journal is None and self.xml_node is not None:
            self._journal = (
                self.xml_node.xpath("MedlineCitation/Article/Journal/Title/text()") or [None]
            )[0]
        return self._journal

    @property
    def pub_date(self) -> str:
        self._parse_date()
        return self._pub_date or ""

    @property
    def pub_year(self) -> int | None:
        self._parse_date()
        return self._pub_year

    @property
    def doi(self) -> str | None:
        if self._doi is None and self.xml_node is not None:
            self._doi = (
                self.xml_node.xpath('MedlineCitation/Article/ELocationID[@EIdType="doi"]/text()')
                or [None]
            )[0]
            if self._doi is None:
                self._doi = (
                    self.xml_node.xpath('PubmedData/ArticleIdList/ArticleId[@IdType="doi"]/text()')
                    or [None]
                )[0]
            if self._doi is not None:
                self._doi = self._doi.rstrip(".")
        return self._doi

    @property
    def pmid(self) -> str | None:
        if self._pmid is None and self.xml_node is not None:
            self._pmid = (self.xml_node.xpath("MedlineCitation/PMID/text()") or [None])[0]
            if self._pmid is None:
                self._pmid = (
                    self.xml_node.xpath(
                        'PubmedData/ArticleIdList/ArticleId[@IdType="pubmed"]/text()'
                    )
                    or [None]
                )[0]
        return self._pmid

    @property
    def authors(self) -> list[str]:
        if self._authors is None and self.xml_node is not None:
            authors: list[str] = []
            for item in self.xml_node.xpath("MedlineCitation/Article/AuthorList/Author"):
                try:
                    if item.find("CollectiveName") is not None:
                        authors.append(item.xpath("CollectiveName/text()")[0])
                    elif item.find("ForeName") is not None and item.find("LastName") is not None:
                        authors.append(
                            item.xpath("ForeName/text()")[0]
                            + " "
                            + item.xpath("LastName/text()")[0]
                        )
                    elif item.find("LastName") is not None:
                        authors.append(item.xpath("LastName/text()")[0])
                    elif item.find("ForeName") is not None:
                        authors.append(item.xpath("ForeName/text()")[0])
                except IndexError:
                    print(
                        "IndexError: author item not processed correctly",
                        file=__import__("sys").stderr,
                    )
            self._authors = authors
        return self._authors or []

    @property
    def affiliations(self) -> list[str]:
        if self._affiliations is None and self.xml_node is not None:
            affiliations: list[str] = []
            for item in self.xml_node.xpath(
                "MedlineCitation/Article/AuthorList/Author/AffiliationInfo/Affiliation/text()"
            ):
                affiliations.append(item.strip())
            self._affiliations = affiliations
        return self._affiliations or []

    @property
    def abstract(self) -> str:
        if self._abstract is None and self.xml_node is not None:
            node = self.xml_node.xpath("MedlineCitation/Article/Abstract")
            if len(node) == 0:
                self._abstract = ""
            else:
                node = node[0]
                text_nodes = node.xpath("AbstractText[not(@Label)]/text()")
                if len(text_nodes) > 0:
                    self._abstract = "".join(text_nodes)
                else:
                    sections = node.xpath("AbstractText[@Label]")
                    if len(sections) == 0:
                        self._abstract = ""
                    else:
                        section_text: list[str] = []
                        for section in sections:
                            st = [str(section.get("Label", "")) + ": "]
                            for child in section.itertext(with_tail=True):
                                if isinstance(child, etree._Element):
                                    st.append(
                                        etree.tostring(child, encoding="unicode", method="html")
                                    )
                                else:
                                    st.append(child)
                            section_text.append("".join(st))
                        self._abstract = "\n".join(section_text)
        return self._abstract or ""

    @property
    def keywords(self) -> list[str]:
        if self._keywords is None and self.xml_node is not None:
            keywords: list[str] = []
            for item in self.xml_node.xpath("MedlineCitation/KeywordList/Keyword"):
                if item is not None and item.text is not None:
                    name = item.text.strip()
                    if name and name not in keywords:
                        keywords.append(name)
            self._keywords = keywords
        return self._keywords or []

    @property
    def language(self) -> str | None:
        if self._language is None and self.xml_node is not None:
            self._language = (
                self.xml_node.xpath("MedlineCitation/Article/Language/text()") or [None]
            )[0]
        return self._language

    @property
    def urls(self) -> list[str]:
        if self._urls is None:
            urls: list[str] = []
            if self.doi:
                urls.append(f"https://doi.org/{self.doi}")
            if self.pmid:
                urls.append(f"https://pubmed.ncbi.nlm.nih.gov/{self.pmid}/")
            self._urls = urls
        return self._urls

    @property
    def pmcid(self) -> str | None:
        if self._pmcid is None and self.xml_node is not None:
            self._pmcid = (
                self.xml_node.xpath('PubmedData/ArticleIdList/ArticleId[@IdType="pmc"]/text()')
                or [None]
            )[0]
        return self._pmcid

    def _parse_date(self) -> None:
        if self._pub_date is not None:
            return
        self._pub_date = ""
        if self.xml_node is None:
            return
        node = self.xml_node.xpath("MedlineCitation/Article/Journal/JournalIssue/PubDate")
        if len(node) == 0:
            node = self.xml_node.xpath("MedlineCitation/Article/ArticleDate")
        if len(node) == 0:
            return

        node = node[0]
        year = node.xpath("Year/text()")
        month = node.xpath("Month/text()")
        day = node.xpath("Day/text()")

        if len(year) == 0:
            medline_date = node.xpath("MedlineDate/text()")
            if medline_date:
                self._pub_date = medline_date[0]
                parts = medline_date[0].split(" ")
                if parts and parts[0].isdigit():
                    self._pub_year = int(parts[0])
            return

        self._pub_year = int(year[0])
        self._pub_date = year[0]
        if month:
            self._pub_date += "-" + month[0]
            if day:
                self._pub_date += "-" + day[0]


class InboxScanner:
    """Scan PubMed XML files and match articles against inbox rules."""

    def __init__(
        self,
        store,
        library_pmids: dict[str, str] | None = None,
        library_dois: dict[str, str] | None = None,
        excluded_pmids: set[str] | None = None,
        excluded_dois: set[str] | None = None,
        max_age_years: int = 0,
    ) -> None:
        """
        Args:
            store: InboxStore instance
            library_pmids: map pmid -> library key, used to skip papers already
                in the library (dedup layer 2)
            library_dois: map normalized doi -> library key, same purpose
            excluded_pmids: set of pmids that must never be recommended
                (papers that were ever trashed; dedup layer 3)
            excluded_dois: set of normalized dois with the same purpose
            max_age_years: skip papers whose pub_year is older than the
                current year minus this threshold; 0 disables the gate
        """
        self.store = store
        self.library_pmids = library_pmids or {}
        self.library_dois = library_dois or {}
        self.excluded_pmids = excluded_pmids or set()
        self.excluded_dois = excluded_dois or set()
        self.max_age_years = max_age_years or 0
        self.pmids_to_remove: set[int] = set()
        self._cancelled = False

    def cancel(self) -> None:
        """Request cancellation of the current scan."""
        self._cancelled = True

    @property
    def is_cancelled(self) -> bool:
        return self._cancelled

    def match_rule(self, paper_info: PaperInfo, rule_type: str, rule_value: str) -> bool:
        """Check if a paper matches a single rule."""
        if rule_type == "keyword":
            return self._match_keyword(paper_info, rule_value)
        elif rule_type == "author":
            return self._match_author(paper_info, rule_value)
        elif rule_type == "affiliation":
            return self._match_affiliation(paper_info, rule_value)
        elif rule_type == "journal":
            return self._match_journal(paper_info, rule_value)
        elif rule_type == "cite":
            return self._match_cite(paper_info, rule_value)
        return False

    def _match_cite(self, paper_info: PaperInfo, cite_pmid: str) -> bool:
        """Match if the paper cites a specific PMID."""
        return cite_pmid in paper_info.xml_node.xpath(
            'PubmedData/ReferenceList/Reference/ArticleIdList/ArticleId[@IdType="pubmed"]/text()'
        )

    def _match_keyword(self, paper_info: PaperInfo, keyword: str) -> bool:
        pattern = re.compile(rf"\b{re.escape(keyword)}\b", re.IGNORECASE)
        return bool(
            pattern.search(paper_info.title or "")
            or pattern.search(paper_info.abstract or "")
            or any(pattern.search(k) for k in (paper_info.keywords or []))
        )

    def _match_author(self, paper_info: PaperInfo, author: str) -> bool:
        """Match author by name in the paper's author list."""
        names = [s.lower() for s in author.split() if s]
        if not names:
            return False
        for item in paper_info.xml_node.xpath("MedlineCitation/Article/AuthorList/Author"):
            fore_name = (item.xpath("./ForeName/text()") or [""])[0]
            last_name = (item.xpath("./LastName/text()") or [""])[0]
            initials = (item.xpath("./Initials/text()") or [""])[0]

            if fore_name and last_name:
                fn = fore_name.lower()
                ln = last_name.lower()
                if len(names) == 1 and names[0] in {fn, ln}:
                    return True
                if len(names) == 2 and (
                    (names[0] == fn and names[1] == ln) or (names[0] == ln and names[1] == fn)
                ):
                    return True
                target = author.lower()
                if target in {fn + " " + ln, ln + " " + fn}:
                    return True
                if initials:
                    i_lower = initials.lower()
                    if len(names) == 2 and (
                        (names[0] == i_lower and names[1] == ln)
                        or (names[0] == ln and names[1] == i_lower)
                    ):
                        return True
                    if target in {i_lower + " " + ln, ln + " " + i_lower}:
                        return True
            else:
                item_name = ""
                if fore_name:
                    item_name = fore_name
                elif last_name:
                    item_name = last_name
                elif item.find("CollectiveName") is not None:
                    item_name = (item.xpath("CollectiveName/text()") or [""])[0]

                if item_name:
                    pattern = re.compile(rf"\b{re.escape(author)}\b", re.IGNORECASE)
                    if pattern.search(item_name):
                        return True
        return False

    def _match_affiliation(self, paper_info: PaperInfo, affiliation: str) -> bool:
        patterns = [
            re.compile(rf"\b{re.escape(n)}\b", re.IGNORECASE) for n in affiliation.split() if n
        ]
        if patterns:
            for item in paper_info.affiliations or []:
                if all(p.search(item) for p in patterns):
                    return True
        return False

    def _match_journal(self, paper_info: PaperInfo, journal: str) -> bool:
        query = " ".join([s for s in journal.split() if s])
        pattern = re.compile(rf"\b{re.escape(query)}\b", re.IGNORECASE)
        return bool(pattern.search(paper_info.journal or ""))

    def scan_file(
        self,
        pubmed_dir: str,
        source: str,
        rules: list[dict],
        force_rescan: bool = False,
        log_callback: callable | None = None,
        rule_hashes: dict[int, str] | None = None,
        rule_cutoffs: dict[int, str] | None = None,
    ) -> dict:
        """Load and scan a single PubMed XML file.

        Only rules that need processing (new or changed) trigger a scan,
        but once the file is parsed, ALL rules active for this file are
        checked. This avoids re-parsing the XML for each rule.

        Args:
            pubmed_dir: Root directory containing baseline/ and updatefiles/
            source: Source name (e.g. 'pubmed25n0001')
            rules: List of rule dicts with keys: id, type, value, label_name
            force_rescan: If True, re-scan even if already recorded
            log_callback: Optional callable(msg: str) for progress logging
            rule_hashes: dict mapping rule_id -> current_content_hash for all rules.
                         Rules whose stored hash differs need re-processing.
            rule_cutoffs: dict mapping rule_id -> created/updated timestamp.
                         Rules whose cutoff is newer than the file's mtime are
                         not applied (unless force_rescan). Prevents new rules
                         from re-matching the entire PubMed history.

        Returns:
            dict with counts: total, matched, skipped (already scanned),
            skipped_in_library (matched but already in the library),
            skipped_excluded (matched but trashed before),
            skipped_old (matched but older than the max age gate),
            cancelled (was cancelled mid-way)
        """
        pubmed_root = normalize_pubmed_root(pubmed_dir)
        candidates = [
            os.path.join(pubmed_root, "baseline", f"{source}.xml.gz"),
            os.path.join(pubmed_root, "updatefiles", f"{source}.xml.gz"),
        ]
        xml_gz_path = next((p for p in candidates if os.path.exists(p)), None)
        if xml_gz_path is None:
            return _empty_result(skipped=True)

        # A rule only applies to files downloaded after the rule was created
        # or last modified, unless the user explicitly force-rescans. This
        # keeps newly added rules from flooding the inbox with the whole
        # PubMed history (see docs/architecture.md inbox dedup section).
        file_mtime = datetime.fromtimestamp(os.path.getmtime(xml_gz_path))
        if force_rescan:
            active_rules = rules
        else:
            rule_cutoffs = rule_cutoffs or {}
            active_rules = [
                r for r in rules if _rule_active_for_file(rule_cutoffs.get(r["id"]), file_mtime)
            ]

        # Determine which rules need processing for this source.
        # A rule needs processing if:
        #   - force_rescan is True, OR
        #   - it has no scan record for this source, OR
        #   - its content hash changed (type or value modified)
        rule_hashes = rule_hashes or {}
        if force_rescan:
            pending_rule_ids = {r["id"] for r in active_rules}
        else:
            existing_scans = self.store.get_rule_file_scans(source, [r["id"] for r in active_rules])
            pending_rule_ids = set()
            for r in active_rules:
                rid = r["id"]
                current_hash = rule_hashes.get(rid, "")
                stored_hash = existing_scans.get(rid, "")
                if rid not in existing_scans or current_hash != stored_hash:
                    pending_rule_ids.add(rid)

        if not pending_rule_ids:
            return _empty_result(skipped=True)

        def log(msg: str) -> None:
            if log_callback:
                log_callback(msg)

        changed_count = len(pending_rule_ids)
        rule_count = len(active_rules)
        if changed_count < rule_count:
            log(f"Processing {source} ({changed_count}/{rule_count} rules need update)")
        else:
            log(f"Loading '{xml_gz_path}'...")

        try:
            tree = etree.parse(xml_gz_path)
            root = tree.getroot()
        except (etree.XMLSyntaxError, etree.ParserError, OSError) as exc:
            # A truncated or corrupted download (e.g. an interrupted fetch)
            # makes libxml2 fail part-way through the file. Skip this source
            # so the rest of the scan can continue instead of aborting the
            # whole batch, and log an actionable message. No scan record is
            # written, so a later run picks the file up once it is intact.
            name = os.path.basename(xml_gz_path)
            log(f"  !! Skipping unreadable file '{name}': {exc}")
            log(
                f"     Likely an incomplete download; re-download {name} "
                f"and verify it against the published '{name}.md5'."
            )
            return _empty_result(corrupt=True)

        total_articles = int(root.xpath("count(/PubmedArticleSet/PubmedArticle)"))

        # Collect removed PMIDs
        self.pmids_to_remove = set()
        for pmid_str in root.xpath("/PubmedArticleSet/DeleteCitation/PMID/text()"):
            if str(pmid_str).isdigit():
                self.pmids_to_remove.add(int(pmid_str))

        log(f"  {total_articles} articles, {len(self.pmids_to_remove)} removed PMIDs")

        matched_count = 0
        skipped_in_library = 0
        skipped_excluded = 0
        skipped_old = 0
        cancelled = False
        min_pub_year = datetime.now().year - self.max_age_years if self.max_age_years > 0 else 0
        for index, article_node in enumerate(
            root.xpath("/PubmedArticleSet/PubmedArticle"), start=1
        ):
            if self._cancelled:
                cancelled = True
                log(f"  Cancelled at article {index} / {total_articles}")
                break

            if index % 500 == 0:
                log(f"  Processing article {index} / {total_articles}")

            paper_info = PaperInfo(article_node)

            # Skip removed
            if (
                paper_info.pmid
                and paper_info.pmid.isdigit()
                and int(paper_info.pmid) in self.pmids_to_remove
            ):
                continue

            # Check against all rules active for this file
            matched_rule_ids: list[int] = []
            for rule in active_rules:
                if self.match_rule(paper_info, rule["type"], rule["value"]):
                    matched_rule_ids.append(rule["id"])

            if not matched_rule_ids:
                continue

            matched_count += 1
            current_source = source

            # Dedup layer 2/3/4: only when the paper has no inbox entry yet
            # (otherwise upsert just refreshes the existing entry in place).
            # Matches by PMID, then by normalized DOI.
            pmid = paper_info.pmid or ""
            doi = (paper_info.doi or "").lower().strip().rstrip(".")
            existing_entry = self.store.get_entry_by_pmid(pmid) if pmid else None
            if existing_entry is None:
                if (pmid and pmid in self.library_pmids) or (doi and doi in self.library_dois):
                    skipped_in_library += 1
                    continue
                if (pmid and pmid in self.excluded_pmids) or (doi and doi in self.excluded_dois):
                    skipped_excluded += 1
                    continue
                pub_year = paper_info.pub_year or 0
                if min_pub_year and 0 < pub_year < min_pub_year:
                    skipped_old += 1
                    continue

            entry = {
                "pmid": paper_info.pmid or "",
                "doi": paper_info.doi or "",
                "title": paper_info.title or "",
                "journal": paper_info.journal or "",
                "pub_year": paper_info.pub_year or 0,
                "authors": "\n".join(paper_info.authors or []),
                "published_date": paper_info.pub_date,
                "abstract": paper_info.abstract,
                "keywords": "\n".join(paper_info.keywords or []),
                "urls": "\n".join(paper_info.urls or []),
                "source": current_source,
                "source_seq": index,
                "matched_rule_ids": str(matched_rule_ids),
            }
            self.store.upsert_entry(entry)

        if not cancelled and self.pmids_to_remove:
            removed = self.store.delete_entries_by_pmids(self.pmids_to_remove)
            if removed:
                log(f"  -> {removed} inbox entries removed (PubMed DeleteCitation)")

        if not cancelled:
            # Record per-rule scan only for rules that needed processing
            recorded_hashes = [(rid, rule_hashes.get(rid, "")) for rid in pending_rule_ids]
            self.store.record_rule_file_scans(source, recorded_hashes)
            log(f"  -> {matched_count} matched articles")
            if skipped_in_library:
                log(f"  -> {skipped_in_library} skipped (already in library)")
            if skipped_excluded:
                log(f"  -> {skipped_excluded} skipped (previously trashed)")
            if skipped_old:
                log(f"  -> {skipped_old} skipped (older than max age)")
        else:
            log(
                f"  -> CANCELLED, scanned {index} / {total_articles} articles, "
                f"{matched_count} matched"
            )

        return {
            "total": total_articles,
            "matched": matched_count,
            "skipped": False,
            "skipped_in_library": skipped_in_library,
            "skipped_excluded": skipped_excluded,
            "skipped_old": skipped_old,
            "cancelled": cancelled,
            "corrupt": False,
        }

    def scan_all(
        self,
        pubmed_dir: str,
        rules: list[dict],
        prefer: str = "updatefiles",
        latest_count: int = 0,
        since_days: int | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        force_rescan: bool = False,
        log_callback: callable | None = None,
        rule_hashes: dict[int, str] | None = None,
        rule_cutoffs: dict[int, str] | None = None,
    ) -> dict:
        """Scan all available PubMed XML files.

        Args:
            pubmed_dir: Root directory containing baseline/ and updatefiles/
            rules: List of rule dicts
            prefer: 'updatefiles' or 'baseline'
            latest_count: Number of latest XML files to scan (0 = all)
            since_days: Only scan files modified within recent N days (None = all)
            date_from: Include files modified on or after this date (YYYY-MM-DD)
            date_to: Include files modified on or before this date (YYYY-MM-DD)
            force_rescan: If True, re-scan even if already recorded
            log_callback: Optional callable(msg: str) for progress logging
            rule_hashes: dict mapping rule_id -> content hash (type+value only)
            rule_cutoffs: dict mapping rule_id -> created/updated timestamp; rules
                newer than a file are not applied to it (unless force_rescan)

        Returns:
            dict with aggregate counts
        """
        sources = collect_xml_sources(
            pubmed_dir, prefer, latest_count, since_days, date_from, date_to
        )

        def log(msg: str) -> None:
            if log_callback:
                log_callback(msg)

        log(f"Found {len(sources)} source file(s)")

        totals = {
            "total": 0,
            "matched": 0,
            "skipped_files": 0,
            "skipped_in_library": 0,
            "skipped_excluded": 0,
            "skipped_old": 0,
            "corrupt_files": 0,
            "cancelled": False,
        }

        for idx, src in enumerate(sources, 1):
            if self._cancelled:
                log(f"\nScan cancelled by user after {idx - 1} file(s).")
                totals["cancelled"] = True
                break

            log(f"\n[{idx}/{len(sources)}] Processing: {src['name']}")
            result = self.scan_file(
                pubmed_dir,
                src["name"],
                rules,
                force_rescan=force_rescan,
                log_callback=log_callback,
                rule_hashes=rule_hashes,
                rule_cutoffs=rule_cutoffs,
            )
            totals["total"] += result["total"]
            totals["matched"] += result["matched"]
            totals["skipped_in_library"] += result["skipped_in_library"]
            totals["skipped_excluded"] += result["skipped_excluded"]
            totals["skipped_old"] += result["skipped_old"]
            if result["skipped"]:
                totals["skipped_files"] += 1
            if result.get("corrupt"):
                totals["corrupt_files"] += 1
            if result["cancelled"]:
                totals["cancelled"] = True
                break

        if totals["cancelled"]:
            log(
                f"\n=== Cancelled: {totals['total']} articles scanned, "
                f"{totals['matched']} matched, "
                f"{totals['skipped_in_library']} skipped (already in library), "
                f"{totals['skipped_excluded']} skipped (previously trashed), "
                f"{totals['skipped_old']} skipped (older than max age) ==="
            )
            _log_corrupt_files(totals["corrupt_files"], log)
        else:
            log(
                f"\n=== Done: {totals['total']} articles scanned, "
                f"{totals['matched']} matched, "
                f"{totals['skipped_in_library']} skipped (already in library), "
                f"{totals['skipped_excluded']} skipped (previously trashed), "
                f"{totals['skipped_old']} skipped (older than max age) ==="
            )
            _log_corrupt_files(totals["corrupt_files"], log)
        return totals
