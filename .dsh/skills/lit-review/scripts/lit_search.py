#!/usr/bin/env python3
"""Zero-dependency open-API literature search and citation audit script.

MIT License. Uses Python 3 standard library ONLY (no third-party packages,
no paid API keys, no browser cookies). Outputs `literature-review/1` JSON.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, TextIO

SCRIPT_REF = ".dsh/skills/lit-review/scripts/lit_search.py"
DEFAULT_SOURCES = ("openalex", "crossref", "europe_pmc", "pubmed", "arxiv")
USER_AGENT = "phytory-lit-review/1.0 (mailto:research@local.invalid)"
ATOM_NS = {"atom": "http://www.w3.org/2005/Atom"}
RETRACTION_KEYWORDS = (
    "retracted:",
    "retraction:",
    "retraction notice",
    "retraction note",
    "withdrawn:",
    "expression of concern",
)
ANTIBOT_MARKERS = (
    "captcha",
    "checking your browser",
    "access denied",
    "just a moment",
    "cloudflare",
)

FetchFn = Callable[[str, dict[str, str] | None, float], tuple[int, str, dict[str, str]]]
SleepFn = Callable[[float], None]


def default_fetch(
    url: str,
    headers: dict[str, str] | None = None,
    timeout: float = 15.0,
) -> tuple[int, str, dict[str, str]]:
    req_headers = {"User-Agent": USER_AGENT, "Accept": "application/json, application/xml;q=0.9, */*;q=0.5"}
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, headers=req_headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            resp_headers = {k.lower(): v for k, v in resp.headers.items()}
            return int(resp.status), body, resp_headers
    except urllib.error.HTTPError as exc:
        if exc.code in (429, 503):
            raise
        body = ""
        try:
            body = exc.read().decode("utf-8", errors="replace")
        except Exception:
            body = ""
        resp_headers = {k.lower(): v for k, v in (exc.headers.items() if exc.headers else [])}
        return int(exc.code), body, resp_headers


@dataclass(frozen=True)
class FetchConfig:
    fetch_fn: FetchFn = default_fetch
    sleep_fn: SleepFn = time.sleep
    max_retries: int = 2
    backoff_base: float = 1.0
    timeout: float = 15.0


def _fetch_with_backoff(
    url: str,
    *,
    config: FetchConfig,
    headers: dict[str, str] | None = None,
) -> tuple[int, str, dict[str, str]]:
    last_error: str | None = None
    for attempt in range(config.max_retries + 1):
        try:
            status, body, resp_headers = config.fetch_fn(url, headers, config.timeout)
            if status in (429, 503):
                last_error = f"HTTP {status} rate limited"
                if attempt < config.max_retries:
                    config.sleep_fn(config.backoff_base * (2**attempt))
                    continue
                raise RuntimeError(f"not_available: HTTP {status} rate limited after retries")
            return status, body, resp_headers
        except urllib.error.HTTPError as exc:
            if exc.code in (429, 503):
                last_error = f"HTTP {exc.code} rate limited"
                if attempt < config.max_retries:
                    config.sleep_fn(config.backoff_base * (2**attempt))
                    continue
                raise RuntimeError(f"not_available: HTTP {exc.code} rate limited after retries") from exc
            raise RuntimeError(f"not_available: HTTP {exc.code} {exc.reason}") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            reason = getattr(exc, "reason", exc)
            raise RuntimeError(f"not_available: network error ({reason})") from exc
    raise RuntimeError(f"not_available: {last_error or 'request failed'}")


def _check_response_ok(status: int, body: str, headers: dict[str, str], *, expect_xml: bool = False) -> None:
    lower_body = body[:2000].lower()
    content_type = (headers.get("content-type") or headers.get("Content-Type") or "").lower()
    if status >= 400:
        if any(marker in lower_body for marker in ANTIBOT_MARKERS):
            raise RuntimeError(f"not_available: HTTP {status} blocked by anti-bot/access check")
        raise RuntimeError(f"not_available: HTTP {status} upstream error")
    if "text/html" in content_type or "<html" in lower_body[:300]:
        raise RuntimeError("not_available: unexpected HTML/anti-bot response instead of API payload")
    if not expect_xml and not body.strip():
        raise RuntimeError("not_available: empty response body")


def normalize_doi(raw: str | None) -> str | None:
    if not raw:
        return None
    cleaned = raw.strip()
    cleaned = re.sub(r"^https?://(?:dx\.)?doi\.org/", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"^doi:\s*", "", cleaned, flags=re.IGNORECASE)
    cleaned = cleaned.strip().rstrip(".")
    return cleaned.lower() if cleaned else None


def normalize_title(raw: str | None) -> str:
    if not raw:
        return ""
    return re.sub(r"[^a-z0-9\u4e00-\u9fff]+", " ", raw.lower()).strip()


def _parse_year(value: Any) -> int | None:
    if isinstance(value, int) and 1800 <= value <= 2100:
        return value
    if isinstance(value, str):
        match = re.search(r"\b(1[89]\d{2}|20\d{2}|2100)\b", value)
        if match:
            return int(match.group(1))
    return None


def _snippet(text: str | None, max_len: int = 320) -> str | None:
    if not text:
        return None
    compact = re.sub(r"\s+", " ", text).strip()
    if not compact:
        return None
    if len(compact) <= max_len:
        return compact
    return compact[: max_len - 1].rstrip() + "…"


def _reconstruct_openalex_abstract(inverted: dict[str, list[int]] | None) -> str | None:
    if not isinstance(inverted, dict) or not inverted:
        return None
    positions: dict[int, str] = {}
    for word, indices in inverted.items():
        if not isinstance(indices, list):
            continue
        for idx in indices:
            if isinstance(idx, int) and idx >= 0:
                positions[idx] = word
    if not positions:
        return None
    return " ".join(positions[i] for i in sorted(positions))


def _title_retraction_note(title: str) -> str | None:
    lower = title.lower()
    for kw in RETRACTION_KEYWORDS:
        if kw in lower:
            return f"Title contains retraction/withdrawal indicator ({kw.rstrip(':')})"
    return None


def _query_openalex(
    query: str,
    max_results: int,
    *,
    config: FetchConfig,
) -> list[dict[str, Any]]:
    params = urllib.parse.urlencode({"search": query, "per-page": str(max_results)})
    url = f"https://api.openalex.org/works?{params}"
    status, body, headers = _fetch_with_backoff(url, config=config)
    _check_response_ok(status, body, headers)
    try:
        data = json.loads(body)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"not_available: invalid OpenAlex JSON ({exc})") from exc

    items: list[dict[str, Any]] = []
    for work in data.get("results") or []:
        title = (work.get("title") or work.get("display_name") or "").strip()
        if not title:
            continue
        doi = normalize_doi(work.get("doi"))
        authors = [
            a.get("author", {}).get("display_name", "").strip()
            for a in (work.get("authorships") or [])
            if a.get("author", {}).get("display_name")
        ]
        primary_loc = work.get("primary_location") or {}
        venue = (primary_loc.get("source") or {}).get("display_name")
        url_val = primary_loc.get("landing_page_url") or (f"https://doi.org/{doi}" if doi else work.get("id"))
        abstract_text = _reconstruct_openalex_abstract(work.get("abstract_inverted_index"))
        retracted = bool(work.get("is_retracted"))
        retraction_note = "OpenAlex metadata marks is_retracted=true" if retracted else _title_retraction_note(title)
        if retraction_note:
            item_status = "retracted"
        elif doi or url_val:
            item_status = "abstract_only"
        else:
            item_status = "unverified"
        items.append(
            _build_raw_item(
                title=title,
                authors=authors,
                year=_parse_year(work.get("publication_year")),
                venue=venue,
                doi=doi,
                url=url_val,
                source="openalex",
                status=item_status,
                retraction_note=retraction_note,
                abstract_snippet=_snippet(abstract_text),
            )
        )
    return items


def _crossref_retraction_note(entry: dict[str, Any], title: str) -> str | None:
    updates = entry.get("update-to") or []
    for upd in updates:
        upd_type = str(upd.get("type") or "").lower()
        label = str(upd.get("label") or "").lower()
        if any(tok in upd_type or tok in label for tok in ("retract", "withdraw", "concern")):
            ref_doi = upd.get("DOI") or ""
            suffix = f" ({ref_doi})" if ref_doi else ""
            return f"Crossref update-to flags {upd.get('type') or upd.get('label')}{suffix}"
    return _title_retraction_note(title)


def _query_crossref(
    query: str,
    max_results: int,
    *,
    config: FetchConfig,
) -> list[dict[str, Any]]:
    params = urllib.parse.urlencode({"query": query, "rows": str(max_results)})
    url = f"https://api.crossref.org/works?{params}"
    status, body, headers = _fetch_with_backoff(url, config=config)
    _check_response_ok(status, body, headers)
    try:
        data = json.loads(body)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"not_available: invalid Crossref JSON ({exc})") from exc

    items: list[dict[str, Any]] = []
    for entry in (data.get("message") or {}).get("items") or []:
        titles = entry.get("title") or []
        title = (titles[0] if isinstance(titles, list) and titles else str(titles or "")).strip()
        if not title:
            continue
        doi = normalize_doi(entry.get("DOI"))
        authors: list[str] = []
        for author in entry.get("author") or []:
            full = " ".join(p for p in (author.get("given"), author.get("family")) if p).strip()
            if full:
                authors.append(full)
        year = None
        for date_key in ("published-print", "published-online", "issued", "created"):
            parts = ((entry.get(date_key) or {}).get("date-parts") or [[]])[0]
            if parts:
                year = _parse_year(parts[0])
                if year:
                    break
        containers = entry.get("container-title") or []
        venue = containers[0] if isinstance(containers, list) and containers else None
        url_val = entry.get("URL") or (f"https://doi.org/{doi}" if doi else None)
        retraction_note = _crossref_retraction_note(entry, title)
        item_status = "retracted" if retraction_note else ("abstract_only" if (doi or url_val) else "unverified")
        abstract_clean = re.sub(r"<[^>]+>", " ", str(entry.get("abstract") or "")) if entry.get("abstract") else None
        items.append(
            _build_raw_item(
                title=title,
                authors=authors,
                year=year,
                venue=venue,
                doi=doi,
                url=url_val,
                source="crossref",
                status=item_status,
                retraction_note=retraction_note,
                abstract_snippet=_snippet(abstract_clean),
            )
        )
    return items


def _query_europe_pmc(
    query: str,
    max_results: int,
    *,
    config: FetchConfig,
) -> list[dict[str, Any]]:
    params = urllib.parse.urlencode(
        {"query": query, "format": "json", "resultType": "core", "pageSize": str(max_results)}
    )
    url = f"https://www.ebi.ac.uk/europepmc/webservices/rest/search?{params}"
    status, body, headers = _fetch_with_backoff(url, config=config)
    _check_response_ok(status, body, headers)
    try:
        data = json.loads(body)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"not_available: invalid Europe PMC JSON ({exc})") from exc

    items: list[dict[str, Any]] = []
    for entry in (data.get("resultList") or {}).get("result") or []:
        title = (entry.get("title") or "").strip().rstrip(".")
        if not title:
            continue
        doi = normalize_doi(entry.get("doi"))
        raw_authors = (entry.get("authorString") or "").rstrip(".")
        authors = [a.strip() for a in raw_authors.split(",") if a.strip()]
        pmid = entry.get("pmid")
        pmcid = entry.get("pmcid")
        url_val = (
            f"https://doi.org/{doi}"
            if doi
            else (
                f"https://europepmc.org/article/PMC/{pmcid}"
                if pmcid
                else (f"https://europepmc.org/article/MED/{pmid}" if pmid else None)
            )
        )
        pub_types = str(entry.get("pubType") or "").lower()
        retraction_note = (
            "Europe PMC pubType flags retracted publication"
            if "retract" in pub_types
            else _title_retraction_note(title)
        )
        item_status = "retracted" if retraction_note else ("abstract_only" if (doi or url_val) else "unverified")
        items.append(
            _build_raw_item(
                title=title,
                authors=authors,
                year=_parse_year(entry.get("pubYear")),
                venue=entry.get("journalTitle"),
                doi=doi,
                url=url_val,
                source="europe_pmc",
                status=item_status,
                retraction_note=retraction_note,
                abstract_snippet=_snippet(entry.get("abstractText")),
            )
        )
    return items


def _query_pubmed(
    query: str,
    max_results: int,
    *,
    config: FetchConfig,
) -> list[dict[str, Any]]:
    search_params = urllib.parse.urlencode({"db": "pubmed", "term": query, "retmax": str(max_results), "retmode": "json"})
    search_url = f"https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?{search_params}"
    status, body, headers = _fetch_with_backoff(search_url, config=config)
    _check_response_ok(status, body, headers)
    try:
        search_data = json.loads(body)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"not_available: invalid PubMed esearch JSON ({exc})") from exc

    idlist = (search_data.get("esearchresult") or {}).get("idlist") or []
    if not idlist:
        return []

    sum_params = urllib.parse.urlencode({"db": "pubmed", "id": ",".join(idlist), "retmode": "json"})
    sum_url = f"https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?{sum_params}"
    status, body, headers = _fetch_with_backoff(sum_url, config=config)
    _check_response_ok(status, body, headers)
    try:
        sum_data = json.loads(body)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"not_available: invalid PubMed esummary JSON ({exc})") from exc

    result = sum_data.get("result") or {}
    items: list[dict[str, Any]] = []
    for uid in result.get("uids") or idlist:
        entry = result.get(str(uid))
        if not isinstance(entry, dict):
            continue
        title = (entry.get("title") or "").strip().rstrip(".")
        if not title:
            continue
        doi = None
        for aid in entry.get("articleids") or []:
            if aid.get("idtype") == "doi":
                doi = normalize_doi(aid.get("value"))
                break
        authors = [a.get("name", "").strip() for a in (entry.get("authors") or []) if a.get("name")]
        pubtypes = [str(pt).lower() for pt in (entry.get("pubtype") or [])]
        retraction_note = (
            "PubMed pubtype flags retracted publication"
            if any("retract" in pt for pt in pubtypes)
            else _title_retraction_note(title)
        )
        url_val = f"https://pubmed.ncbi.nlm.nih.gov/{uid}/"
        item_status = "retracted" if retraction_note else "abstract_only"
        items.append(
            _build_raw_item(
                title=title,
                authors=authors,
                year=_parse_year(entry.get("pubdate")),
                venue=entry.get("fulljournalname") or entry.get("source"),
                doi=doi,
                url=url_val,
                source="pubmed",
                status=item_status,
                retraction_note=retraction_note,
                abstract_snippet=None,
            )
        )
    return items


def _query_arxiv(
    query: str,
    max_results: int,
    *,
    config: FetchConfig,
) -> list[dict[str, Any]]:
    params = urllib.parse.urlencode({"search_query": f"all:{query}", "start": "0", "max_results": str(max_results)})
    url = f"https://export.arxiv.org/api/query?{params}"
    status, body, headers = _fetch_with_backoff(
        url,
        config=config,
        headers={"Accept": "application/atom+xml, application/xml"},
    )
    _check_response_ok(status, body, headers, expect_xml=True)
    try:
        root = ET.fromstring(body)
    except ET.ParseError as exc:
        raise RuntimeError(f"not_available: invalid arXiv Atom XML ({exc})") from exc

    items: list[dict[str, Any]] = []
    for entry in root.findall("atom:entry", ATOM_NS):
        title_el = entry.find("atom:title", ATOM_NS)
        title = re.sub(r"\s+", " ", (title_el.text or "")).strip() if title_el is not None else ""
        if not title:
            continue
        authors = [
            (a.text or "").strip()
            for a in entry.findall("atom:author/atom:name", ATOM_NS)
            if (a.text or "").strip()
        ]
        published_el = entry.find("atom:published", ATOM_NS)
        year = _parse_year(published_el.text if published_el is not None else None)
        summary_el = entry.find("atom:summary", ATOM_NS)
        abstract_text = summary_el.text if summary_el is not None else None
        url_val = None
        for link in entry.findall("atom:link", ATOM_NS):
            if link.attrib.get("rel") == "alternate" and link.attrib.get("href"):
                url_val = link.attrib["href"]
                break
        if not url_val:
            id_el = entry.find("atom:id", ATOM_NS)
            url_val = (id_el.text or "").strip() if id_el is not None else None
        retraction_note = _title_retraction_note(title)
        if not retraction_note and abstract_text and "withdrawn" in abstract_text.lower():
            retraction_note = "arXiv summary indicates withdrawn preprint"
        item_status = "retracted" if retraction_note else ("abstract_only" if url_val else "unverified")
        items.append(
            _build_raw_item(
                title=title,
                authors=authors,
                year=year,
                venue="arXiv preprint",
                doi=None,
                url=url_val,
                source="arxiv",
                status=item_status,
                retraction_note=retraction_note,
                abstract_snippet=_snippet(abstract_text),
            )
        )
    return items


SOURCE_HANDLERS = {
    "openalex": _query_openalex,
    "crossref": _query_crossref,
    "europe_pmc": _query_europe_pmc,
    "pubmed": _query_pubmed,
    "arxiv": _query_arxiv,
}


def _build_raw_item(
    *,
    title: str,
    authors: list[str],
    year: int | None,
    venue: str | None,
    doi: str | None,
    url: str | None,
    source: str,
    status: str,
    retraction_note: str | None = None,
    abstract_snippet: str | None = None,
    local_pdf_path: str | None = None,
) -> dict[str, Any]:
    item: dict[str, Any] = {
        "title": title,
        "authors": authors,
        "year": year,
        "source": source,
        "status": status,
    }
    if venue:
        item["venue"] = venue
    if doi:
        item["doi"] = doi
    if url:
        item["url"] = url
    if retraction_note:
        item["retraction_note"] = retraction_note
    if abstract_snippet:
        item["abstract_snippet"] = abstract_snippet
    if local_pdf_path:
        item["local_pdf_path"] = local_pdf_path
    return item


def _load_local_pdfs(
    local_pdfs: list[str],
    workspace_root: Path | None,
) -> tuple[list[dict[str, Any]], list[dict[str, str]]]:
    items: list[dict[str, Any]] = []
    unavailable: list[dict[str, str]] = []
    root_resolved = workspace_root.resolve() if workspace_root else None
    for raw_path in local_pdfs:
        candidate = Path(raw_path)
        if not candidate.is_absolute() and root_resolved is not None:
            candidate = root_resolved / candidate
        if not candidate.exists() or not candidate.is_file():
            unavailable.append(
                {
                    "source": "user_pdf_local",
                    "reason": f"not_available: local PDF not found ({raw_path})",
                }
            )
            continue
        display_path = raw_path
        if root_resolved is not None:
            try:
                display_path = candidate.resolve().relative_to(root_resolved).as_posix()
            except ValueError:
                display_path = candidate.as_posix()
        stem_title = re.sub(r"[_\-]+", " ", candidate.stem).strip() or candidate.name
        year = _parse_year(candidate.stem)
        items.append(
            _build_raw_item(
                title=stem_title,
                authors=["Local PDF (user-supplied)"],
                year=year,
                venue="Local PDF",
                doi=None,
                url=None,
                source="user_pdf_local",
                status="verified_fulltext",
                local_pdf_path=display_path,
            )
        )
    return items, unavailable


def _deduplicate_items(raw_items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    deduped: list[dict[str, Any]] = []
    index_by_doi: dict[str, int] = {}
    index_by_title: dict[str, int] = {}

    for item in raw_items:
        doi = item.get("doi")
        norm_title = normalize_title(item.get("title"))
        existing_idx: int | None = None
        if doi and doi in index_by_doi:
            existing_idx = index_by_doi[doi]
        elif norm_title and norm_title in index_by_title:
            existing_idx = index_by_title[norm_title]

        if existing_idx is None:
            idx = len(deduped)
            copied = dict(item)
            deduped.append(copied)
            if doi:
                index_by_doi[doi] = idx
            if norm_title:
                index_by_title[norm_title] = idx
        else:
            existing = deduped[existing_idx]
            # Safety-first status merge: retraction ALWAYS overrides; verified_fulltext overrides abstract_only
            if item["status"] == "retracted":
                existing["status"] = "retracted"
                if item.get("retraction_note"):
                    existing["retraction_note"] = item["retraction_note"]
            elif existing["status"] != "retracted" and item["status"] == "verified_fulltext":
                existing["status"] = "verified_fulltext"
                if item.get("local_pdf_path"):
                    existing["local_pdf_path"] = item["local_pdf_path"]
            for field in ("venue", "doi", "url", "abstract_snippet", "local_pdf_path"):
                if not existing.get(field) and item.get(field):
                    existing[field] = item[field]
            if not existing.get("authors") and item.get("authors"):
                existing["authors"] = item["authors"]
            if existing.get("year") is None and item.get("year") is not None:
                existing["year"] = item["year"]
            if existing.get("doi") and existing["doi"] not in index_by_doi:
                index_by_doi[existing["doi"]] = existing_idx
    return deduped


def _assign_ids(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    for idx, item in enumerate(items, start=1):
        basis = item.get("doi") or item.get("local_pdf_path") or f"{item.get('source')}:{item.get('title')}"
        digest = hashlib.sha256(str(basis).encode("utf-8")).hexdigest()[:8]
        enriched = {"id": f"lit-{idx}-{digest}", **item}
        result.append(enriched)
    return result


def _format_bibtex(items: list[dict[str, Any]], topic: str, fetched_at: str) -> str:
    lines = [
        "% external / not_evidence — Generated by .dsh/skills/lit-review/scripts/lit_search.py",
        f"% Topic: {topic}",
        f"% Fetched at: {fetched_at}",
        "",
    ]
    for idx, item in enumerate(items, start=1):
        first_author = (item.get("authors") or ["unknown"])[0]
        author_slug = re.sub(r"[^a-z0-9]+", "", first_author.lower())[:16] or "ref"
        year_str = str(item.get("year") or "nd")
        cite_key = f"{author_slug}{year_str}_{idx}"
        entry_type = "misc" if item.get("source") in ("arxiv", "user_pdf_local") else "article"
        lines.append(f"@{entry_type}{{{cite_key},")
        lines.append(f"  title = {{{item['title']}}},")
        if item.get("authors"):
            lines.append(f"  author = {{{' and '.join(item['authors'])}}},")
        if item.get("year"):
            lines.append(f"  year = {{{item['year']}}},")
        if item.get("venue"):
            lines.append(f"  journal = {{{item['venue']}}},")
        if item.get("doi"):
            lines.append(f"  doi = {{{item['doi']}}},")
        if item.get("url"):
            lines.append(f"  url = {{{item['url']}}},")
        note_parts = [f"status={item['status']}", f"source={item['source']}", "external/not_evidence"]
        if item.get("retraction_note"):
            note_parts.append(f"RETRACTED: {item['retraction_note']}")
        lines.append(f"  note = {{{'; '.join(note_parts)}}},")
        lines.append("}")
        lines.append("")
    return "\n".join(lines)


def _format_markdown(payload: dict[str, Any]) -> str:
    prisma = payload["prisma"]
    lines = [
        f"# 文献检索与引文审计：{payload['topic']}",
        "",
        "> **边界声明：`external / not_evidence`** — 本文件汇总外部开放文献与本地导入 PDF，仅用于研究背景与引文核验，**不属于冻结科学证据库（`Evidence record`）**。",
        "",
        f"- **检索摘要**：{payload['query_summary']}",
        f"- **检索时间**：{payload['provenance']['fetched_at']}",
        f"- **已查询来源**：{', '.join(payload['sources_queried']) or '无'}",
        f"- **PRISMA 漏斗**：识别 `{prisma['identified']}` → 去重 `{prisma['deduplicated']}` → 筛选 `{prisma['screened']}` → 纳入 `{prisma['included']}`",
        "",
    ]
    if payload["sources_unavailable"]:
        lines.append("## 不可用来源与检索缺口")
        lines.append("")
        for gap in payload["sources_unavailable"]:
            lines.append(f"- `{gap['source']}`：{gap['reason']}")
        lines.append("")

    lines.append("## 引文核验表")
    lines.append("")
    lines.append("| ID | 年份 | 状态 | 来源 | 标题 | DOI / 本地路径 |")
    lines.append("|---|---:|---|---|---|---|")
    for item in payload["items"]:
        locator = item.get("doi") or item.get("local_pdf_path") or item.get("url") or "—"
        title = item["title"].replace("|", "\\|")
        status_cell = item["status"]
        if item.get("retraction_note"):
            status_cell = f"{status_cell} ({item['retraction_note'].replace('|', '/')})"
        lines.append(
            f"| `{item['id']}` | {item.get('year') or '—'} | `{status_cell}` | `{item['source']}` | {title} | {locator} |"
        )
    lines.append("")
    return "\n".join(lines)


def _workspace_rel(path: Path, workspace_root: Path | None) -> str:
    if workspace_root is None:
        return path.as_posix()
    try:
        return path.resolve().relative_to(workspace_root.resolve()).as_posix()
    except ValueError:
        return path.as_posix()


def write_artifacts(
    payload: dict[str, Any],
    out_dir: Path,
    workspace_root: Path | None = None,
) -> list[dict[str, str]]:
    out_dir.mkdir(parents=True, exist_ok=True)
    md_path = out_dir / "review.md"
    bib_path = out_dir / "references.bib"
    json_path = out_dir / "citations.json"

    artifacts = [
        {"kind": "markdown", "workspace_path": _workspace_rel(md_path, workspace_root)},
        {"kind": "bibtex", "workspace_path": _workspace_rel(bib_path, workspace_root)},
        {"kind": "json", "workspace_path": _workspace_rel(json_path, workspace_root)},
    ]
    payload["artifacts"] = artifacts

    md_path.write_text(_format_markdown(payload), encoding="utf-8")
    bib_path.write_text(
        _format_bibtex(payload["items"], payload["topic"], payload["provenance"]["fetched_at"]),
        encoding="utf-8",
    )
    json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return artifacts


def run_search(
    *,
    topic: str,
    query: str,
    sources: list[str] | tuple[str, ...] = DEFAULT_SOURCES,
    max_per_source: int = 10,
    year_from: int | None = None,
    year_to: int | None = None,
    local_pdfs: list[str] | None = None,
    out_dir: str | Path | None = None,
    workspace_root: str | Path | None = None,
    max_retries: int = 2,
    backoff_base: float = 1.0,
    timeout: float = 15.0,
    fetch_fn: FetchFn = default_fetch,
    sleep_fn: SleepFn = time.sleep,
) -> dict[str, Any]:
    raw_items: list[dict[str, Any]] = []
    sources_queried: list[str] = []
    sources_unavailable: list[dict[str, str]] = []
    ws_root = Path(workspace_root) if workspace_root else None
    fetch_config = FetchConfig(
        fetch_fn=fetch_fn,
        sleep_fn=sleep_fn,
        max_retries=max_retries,
        backoff_base=backoff_base,
        timeout=timeout,
    )

    for source in sources:
        src = source.strip().lower()
        if not src:
            continue
        sources_queried.append(src)
        handler = SOURCE_HANDLERS.get(src)
        if handler is None:
            sources_unavailable.append({"source": src, "reason": f"not_available: unsupported source '{src}'"})
            continue
        try:
            fetched = handler(query, max_per_source, config=fetch_config)
            raw_items.extend(fetched)
        except Exception as exc:
            msg = str(exc)
            if not msg.startswith("not_available:"):
                msg = f"not_available: {msg}"
            sources_unavailable.append({"source": src, "reason": msg})

    if local_pdfs:
        if "user_pdf_local" not in sources_queried:
            sources_queried.append("user_pdf_local")
        local_items, local_errors = _load_local_pdfs(local_pdfs, ws_root)
        raw_items.extend(local_items)
        sources_unavailable.extend(local_errors)

    identified = len(raw_items)
    deduped = _deduplicate_items(raw_items)
    deduplicated_count = len(deduped)

    screened: list[dict[str, Any]] = []
    for item in deduped:
        year = item.get("year")
        if item.get("source") != "user_pdf_local" and year is not None:
            if year_from is not None and year < year_from:
                continue
            if year_to is not None and year > year_to:
                continue
        screened.append(item)

    final_items = _assign_ids(screened)
    fetched_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    window_note = ""
    if year_from or year_to:
        window_note = f" | years={year_from or '*'}..{year_to or '*'}"

    payload: dict[str, Any] = {
        "schema_version": "literature-review/1",
        "topic": topic,
        "query_summary": f"query={query!r}{window_note} | max_per_source={max_per_source}",
        "sources_queried": sources_queried,
        "sources_unavailable": sources_unavailable,
        "prisma": {
            "identified": identified,
            "deduplicated": deduplicated_count,
            "screened": len(screened),
            "included": len(final_items),
        },
        "items": final_items,
        "artifacts": [],
        "provenance": {
            "evidence_boundary": "external_not_evidence",
            "fetched_at": fetched_at,
            "script_ref": SCRIPT_REF,
        },
    }

    if out_dir is not None:
        write_artifacts(payload, Path(out_dir), ws_root)

    return payload


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Zero-dependency open-API literature search and citation audit.")
    parser.add_argument("--topic", required=True, help="Human-readable review topic.")
    parser.add_argument("--query", required=True, help="Search query string for open APIs.")
    parser.add_argument(
        "--sources",
        default=",".join(DEFAULT_SOURCES),
        help=f"Comma-separated open sources (default: {','.join(DEFAULT_SOURCES)}).",
    )
    parser.add_argument("--max-per-source", type=int, default=10, help="Max results per source.")
    parser.add_argument("--year-from", type=int, default=None, help="Inclusive start year filter.")
    parser.add_argument("--year-to", type=int, default=None, help="Inclusive end year filter.")
    parser.add_argument(
        "--local-pdfs",
        nargs="*",
        default=[],
        help="Optional local PDF paths dragged onto canvas (@path) to merge as verified_fulltext.",
    )
    parser.add_argument("--out-dir", default=None, help="Optional directory to write review.md, references.bib, citations.json.")
    parser.add_argument("--workspace-root", default=None, help="Optional workspace root for relative artifact paths.")
    parser.add_argument("--max-retries", type=int, default=2, help="Retries on HTTP 429/503 with exponential backoff.")
    parser.add_argument("--backoff-base", type=float, default=1.0, help="Initial backoff delay in seconds.")
    parser.add_argument("--timeout", type=float, default=15.0, help="HTTP request timeout in seconds.")
    return parser


def main(
    argv: list[str] | None = None,
    *,
    fetch_fn: FetchFn = default_fetch,
    sleep_fn: SleepFn = time.sleep,
    stdout: TextIO | None = None,
) -> int:
    args = build_parser().parse_args(argv)
    sources = [s.strip() for s in args.sources.split(",") if s.strip()]
    local_pdfs: list[str] = []
    for entry in args.local_pdfs or []:
        for part in entry.split(","):
            if part.strip():
                local_pdfs.append(part.strip())

    payload = run_search(
        topic=args.topic,
        query=args.query,
        sources=sources,
        max_per_source=args.max_per_source,
        year_from=args.year_from,
        year_to=args.year_to,
        local_pdfs=local_pdfs or None,
        out_dir=args.out_dir,
        workspace_root=args.workspace_root,
        max_retries=args.max_retries,
        backoff_base=args.backoff_base,
        timeout=args.timeout,
        fetch_fn=fetch_fn,
        sleep_fn=sleep_fn,
    )
    out = stdout if stdout is not None else sys.stdout
    out.write(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
