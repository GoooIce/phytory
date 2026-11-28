"""Offline unit tests for `.dsh/skills/lit-review/scripts/lit_search.py`."""

from __future__ import annotations

import importlib.util
import io
import json
import sys
import urllib.error
from pathlib import Path
from typing import Any

import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
SCRIPT_PATH = REPO_ROOT / ".dsh" / "skills" / "lit-review" / "scripts" / "lit_search.py"


def load_lit_search_module():
    if not SCRIPT_PATH.exists():
        pytest.fail(f"Missing lit_search.py at {SCRIPT_PATH}")
    spec = importlib.util.spec_from_file_location("lit_search", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["lit_search"] = module
    spec.loader.exec_module(module)
    return module


OPENALEX_FIXTURE = {
    "results": [
        {
            "id": "https://openalex.org/W1001",
            "doi": "https://doi.org/10.1038/s41477-024-00001-x",
            "title": "Nitrogen signaling and root metabolome dynamics in maize",
            "publication_year": 2024,
            "authorships": [
                {"author": {"display_name": "Alice Zhang"}},
                {"author": {"display_name": "Bob Li"}},
            ],
            "primary_location": {
                "source": {"display_name": "Nature Plants"},
                "landing_page_url": "https://doi.org/10.1038/s41477-024-00001-x",
            },
            "is_retracted": False,
            "open_access": {"is_oa": True, "oa_url": "https://pmc.ncbi.nlm.nih.gov/articles/PMC1001/"},
            "abstract_inverted_index": {
                "Maize": [0],
                "roots": [1],
                "reprogram": [2],
                "nitrogen": [3],
                "metabolism.": [4],
            },
        },
        {
            "id": "https://openalex.org/W1002",
            "doi": "https://doi.org/10.1093/plcell/koae002",
            "title": "Retracted study on synthetic maize signaling",
            "publication_year": 2023,
            "authorships": [{"author": {"display_name": "Eve Doe"}}],
            "primary_location": {"source": {"display_name": "The Plant Cell"}},
            "is_retracted": True,
            "open_access": {"is_oa": False},
        },
    ]
}

CROSSREF_FIXTURE = {
    "message": {
        "items": [
            {
                # Duplicate DOI of OpenAlex W1001 to verify deduplication
                "DOI": "10.1038/s41477-024-00001-X",
                "title": ["Nitrogen signaling and root metabolome dynamics in maize"],
                "author": [{"given": "Alice", "family": "Zhang"}],
                "published-print": {"date-parts": [[2024, 5, 1]]},
                "container-title": ["Nature Plants"],
                "URL": "https://doi.org/10.1038/s41477-024-00001-x",
            },
            {
                "DOI": "10.1111/nph.99999",
                "title": ["Benzoxazinoid biosynthesis under low nitrogen"],
                "author": [{"given": "Carol", "family": "Wang"}],
                "issued": {"date-parts": [[2022]]},
                "container-title": ["New Phytologist"],
                "URL": "https://doi.org/10.1111/nph.99999",
                "update-to": [
                    {
                        "type": "retraction",
                        "label": "Retraction",
                        "DOI": "10.1111/nph.99999-ret",
                    }
                ],
            },
        ]
    }
}

EUROPE_PMC_FIXTURE = {
    "resultList": {
        "result": [
            {
                "id": "38880001",
                "pmid": "38880001",
                "pmcid": "PMC10888001",
                "doi": "10.1016/j.molp.2024.01.005",
                "title": "Multi-omics integration of maize nitrogen efficiency",
                "authorString": "David Chen, Grace Wu.",
                "pubYear": "2024",
                "journalTitle": "Molecular Plant",
                "isOpenAccess": "Y",
                "abstractText": "We integrated transcriptomics and metabolomics across 300 inbred lines.",
            }
        ]
    }
}

PUBMED_ESEARCH_FIXTURE = {
    "esearchresult": {
        "idlist": ["39000123"],
    }
}

PUBMED_ESUMMARY_FIXTURE = {
    "result": {
        "uids": ["39000123"],
        "39000123": {
            "uid": "39000123",
            "title": "Rhizosphere nitrogen assimilation in Zea mays.",
            "authors": [{"name": "Frank Liu"}],
            "pubdate": "2025 Jan",
            "fulljournalname": "Plant Physiology",
            "articleids": [
                {"idtype": "pubmed", "value": "39000123"},
                {"idtype": "doi", "value": "10.1093/plphys/kiae123"},
            ],
            "pubtype": ["Journal Article"],
        },
    }
}

ARXIV_XML_FIXTURE = """<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2501.01234v1</id>
    <published>2025-01-10T00:00:00Z</published>
    <title>Graph neural priors for plant multi-omics discovery</title>
    <summary>A preprint introducing graph neural priors on plant multi-omics datasets.</summary>
    <author><name>Helen Sun</name></author>
    <author><name>Ivan Zhao</name></author>
    <link rel="alternate" type="text/html" href="https://arxiv.org/abs/2501.01234"/>
  </entry>
</feed>
"""


def _make_router_fetch(overrides: dict[str, Any] | None = None):
    overrides = overrides or {}

    def fetch(url: str, headers: dict[str, str] | None = None, timeout: float = 15.0) -> tuple[int, str, dict[str, str]]:
        for needle, handler in overrides.items():
            if needle in url:
                if callable(handler):
                    return handler(url, headers, timeout)
                raise handler
        if "api.openalex.org" in url:
            return 200, json.dumps(OPENALEX_FIXTURE), {"Content-Type": "application/json"}
        if "api.crossref.org" in url:
            return 200, json.dumps(CROSSREF_FIXTURE), {"Content-Type": "application/json"}
        if "ebi.ac.uk/europepmc" in url:
            return 200, json.dumps(EUROPE_PMC_FIXTURE), {"Content-Type": "application/json"}
        if "eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi" in url:
            return 200, json.dumps(PUBMED_ESEARCH_FIXTURE), {"Content-Type": "application/json"}
        if "eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi" in url:
            return 200, json.dumps(PUBMED_ESUMMARY_FIXTURE), {"Content-Type": "application/json"}
        if "export.arxiv.org/api/query" in url:
            return 200, ARXIV_XML_FIXTURE, {"Content-Type": "application/atom+xml"}
        raise AssertionError(f"Unexpected URL in offline fixture test: {url}")

    return fetch


def test_all_five_open_apis_parse_deduplicate_and_detect_retractions():
    lit_search = load_lit_search_module()
    payload = lit_search.run_search(
        topic="Maize nitrogen multi-omics",
        query="maize nitrogen metabolomics",
        sources=["openalex", "crossref", "europe_pmc", "pubmed", "arxiv"],
        max_per_source=10,
        fetch_fn=_make_router_fetch(),
        sleep_fn=lambda _: None,
    )

    assert payload["schema_version"] == "literature-review/1"
    assert payload["topic"] == "Maize nitrogen multi-omics"
    assert payload["sources_queried"] == ["openalex", "crossref", "europe_pmc", "pubmed", "arxiv"]
    assert payload["sources_unavailable"] == []
    assert payload["provenance"]["evidence_boundary"] == "external_not_evidence"
    assert payload["provenance"]["script_ref"].endswith("lit_search.py")

    # 2 OpenAlex + 2 Crossref + 1 Europe PMC + 1 PubMed + 1 arXiv = 7 identified;
    # 1 duplicate DOI (10.1038/s41477-024-00001-x) deduplicated -> 6 unique items.
    assert payload["prisma"]["identified"] == 7
    assert payload["prisma"]["deduplicated"] == 6
    assert payload["prisma"]["screened"] == 6
    assert payload["prisma"]["included"] == 6
    assert len(payload["items"]) == 6

    by_doi = {item.get("doi"): item for item in payload["items"] if item.get("doi")}
    assert by_doi["10.1038/s41477-024-00001-x"]["status"] == "abstract_only"
    assert "Maize roots reprogram nitrogen metabolism." in by_doi["10.1038/s41477-024-00001-x"]["abstract_snippet"]

    # Both OpenAlex is_retracted=True and Crossref update-to retraction are flagged
    assert by_doi["10.1093/plcell/koae002"]["status"] == "retracted"
    assert by_doi["10.1093/plcell/koae002"].get("retraction_note")
    assert by_doi["10.1111/nph.99999"]["status"] == "retracted"
    assert "retraction" in by_doi["10.1111/nph.99999"]["retraction_note"].lower()

    # Europe PMC, PubMed, arXiv parsed cleanly
    assert by_doi["10.1016/j.molp.2024.01.005"]["source"] == "europe_pmc"
    assert by_doi["10.1093/plphys/kiae123"]["source"] == "pubmed"
    arxiv_items = [item for item in payload["items"] if item["source"] == "arxiv"]
    assert len(arxiv_items) == 1
    assert arxiv_items[0]["year"] == 2025
    assert arxiv_items[0]["authors"] == ["Helen Sun", "Ivan Zhao"]


def test_http_429_exponential_backoff_recovers_and_degrades_gracefully():
    lit_search = load_lit_search_module()
    openalex_attempts = {"n": 0}
    crossref_attempts = {"n": 0}
    sleeps: list[float] = []

    def flaky_openalex(url, headers, timeout):
        openalex_attempts["n"] += 1
        if openalex_attempts["n"] < 3:
            raise urllib.error.HTTPError(url, 429, "Too Many Requests", hdrs=None, fp=io.BytesIO(b"rate limited"))
        return 200, json.dumps(OPENALEX_FIXTURE), {"Content-Type": "application/json"}

    def always_429_crossref(url, headers, timeout):
        crossref_attempts["n"] += 1
        raise urllib.error.HTTPError(url, 429, "Too Many Requests", hdrs=None, fp=io.BytesIO(b"rate limited"))

    payload = lit_search.run_search(
        topic="Rate limit test",
        query="maize",
        sources=["openalex", "crossref"],
        max_per_source=5,
        max_retries=2,
        backoff_base=0.5,
        fetch_fn=_make_router_fetch(
            {
                "api.openalex.org": flaky_openalex,
                "api.crossref.org": always_429_crossref,
            }
        ),
        sleep_fn=sleeps.append,
    )

    assert openalex_attempts["n"] == 3
    assert crossref_attempts["n"] == 3
    # Backoff delays must grow exponentially (0.5, 1.0)
    assert sleeps[:2] == [0.5, 1.0]
    assert any(item["source"] == "openalex" for item in payload["items"])
    assert len(payload["sources_unavailable"]) == 1
    assert payload["sources_unavailable"][0]["source"] == "crossref"
    assert "not_available" in payload["sources_unavailable"][0]["reason"]
    assert "429" in payload["sources_unavailable"][0]["reason"]


def test_network_error_and_antibot_html_report_not_available_with_zero_fabrication():
    lit_search = load_lit_search_module()

    def network_down(url, headers, timeout):
        raise urllib.error.URLError("offline test environment")

    def antibot_html(url, headers, timeout):
        return 403, "<html><body>Checking your browser / CAPTCHA</body></html>", {"Content-Type": "text/html"}

    payload = lit_search.run_search(
        topic="Offline failure test",
        query="maize",
        sources=["openalex", "europe_pmc"],
        fetch_fn=_make_router_fetch(
            {
                "api.openalex.org": network_down,
                "ebi.ac.uk/europepmc": antibot_html,
            }
        ),
        sleep_fn=lambda _: None,
    )

    assert payload["items"] == []
    assert payload["prisma"] == {"identified": 0, "deduplicated": 0, "screened": 0, "included": 0}
    assert len(payload["sources_unavailable"]) == 2
    by_src = {entry["source"]: entry["reason"] for entry in payload["sources_unavailable"]}
    assert by_src["openalex"].startswith("not_available:")
    assert by_src["europe_pmc"].startswith("not_available:")


def test_local_pdfs_and_artifact_output_with_external_not_evidence_header(tmp_path: Path):
    lit_search = load_lit_search_module()
    local_pdf = tmp_path / "cnki_maize_nitrogen_2024.pdf"
    local_pdf.write_bytes(b"%PDF-1.4\n% minimal local fixture\n")
    out_dir = tmp_path / "research" / "literature-reviews" / "maize-n-demo"

    stdout_buf = io.StringIO()
    exit_code = lit_search.main(
        [
            "--topic",
            "Maize N demo",
            "--query",
            "maize nitrogen",
            "--sources",
            "europe_pmc",
            "--local-pdfs",
            str(local_pdf),
            "--out-dir",
            str(out_dir),
            "--workspace-root",
            str(tmp_path),
        ],
        fetch_fn=_make_router_fetch(),
        sleep_fn=lambda _: None,
        stdout=stdout_buf,
    )

    assert exit_code == 0
    payload = json.loads(stdout_buf.getvalue())

    local_items = [item for item in payload["items"] if item["source"] == "user_pdf_local"]
    assert len(local_items) == 1
    assert local_items[0]["status"] == "verified_fulltext"
    assert local_items[0]["local_pdf_path"] == "cnki_maize_nitrogen_2024.pdf"

    # Artifacts written to disk and listed in payload
    kinds = {art["kind"]: art["workspace_path"] for art in payload["artifacts"]}
    assert set(kinds.keys()) == {"markdown", "bibtex", "json"}

    md_text = (tmp_path / kinds["markdown"]).read_text(encoding="utf-8")
    bib_text = (tmp_path / kinds["bibtex"]).read_text(encoding="utf-8")
    json_data = json.loads((tmp_path / kinds["json"]).read_text(encoding="utf-8"))

    assert "external / not_evidence" in md_text
    assert "external / not_evidence" in bib_text
    assert json_data["provenance"]["evidence_boundary"] == "external_not_evidence"
    assert "10.1016/j.molp.2024.01.005" in bib_text


def test_title_dedup_retraction_override_year_filter_and_missing_local_pdf(tmp_path: Path):
    lit_search = load_lit_search_module()
    openalex_old_and_dup = {
        "results": [
            {
                "id": "https://openalex.org/W2001",
                "title": "Shared title without DOI",
                "publication_year": 2024,
                "authorships": [{"author": {"display_name": "Author A"}}],
                "is_retracted": False,
            },
            {
                "id": "https://openalex.org/W2002",
                "doi": "https://doi.org/10.1000/old.2010",
                "title": "Older baseline study",
                "publication_year": 2010,
                "authorships": [{"author": {"display_name": "Author Old"}}],
                "is_retracted": False,
            },
        ]
    }
    crossref_retract_same_title = {
        "message": {
            "items": [
                {
                    "DOI": "10.1000/retracted.2024",
                    "title": ["Shared title without DOI!"],
                    "author": [{"given": "Author", "family": "A"}],
                    "issued": {"date-parts": [[2024]]},
                    "update-to": [{"type": "retraction", "label": "Retraction"}],
                }
            ]
        }
    }

    payload = lit_search.run_search(
        topic="Edge cases",
        query="shared",
        sources=["openalex", "crossref"],
        year_from=2020,
        year_to=2025,
        local_pdfs=[str(tmp_path / "does_not_exist.pdf")],
        fetch_fn=_make_router_fetch(
            {
                "api.openalex.org": lambda *_: (200, json.dumps(openalex_old_and_dup), {"Content-Type": "application/json"}),
                "api.crossref.org": lambda *_: (200, json.dumps(crossref_retract_same_title), {"Content-Type": "application/json"}),
            }
        ),
        sleep_fn=lambda _: None,
    )

    # 3 raw items -> 2 deduplicated -> 1 screened after 2020..2025 window
    assert payload["prisma"] == {"identified": 3, "deduplicated": 2, "screened": 1, "included": 1}
    assert len(payload["items"]) == 1
    assert payload["items"][0]["status"] == "retracted"
    assert payload["items"][0]["doi"] == "10.1000/retracted.2024"
    assert any(
        gap["source"] == "user_pdf_local" and gap["reason"].startswith("not_available:")
        for gap in payload["sources_unavailable"]
    )


def test_lit_search_uses_python_stdlib_only():
    import ast

    source = SCRIPT_PATH.read_text(encoding="utf-8")
    tree = ast.parse(source)
    imported: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                imported.add(alias.name.split(".")[0])
        elif isinstance(node, ast.ImportFrom) and node.module:
            imported.add(node.module.split(".")[0])

    non_stdlib = sorted(mod for mod in imported if mod not in sys.stdlib_module_names)
    assert non_stdlib == [], f"lit_search.py must use Python 3 stdlib only, found: {non_stdlib}"
