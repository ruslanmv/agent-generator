"""Knowledge base: text extraction, chunking and retrieval.

Retrieval is lexical (BM25). It needs no embedding model, no vector database and no network,
so the same index works in the hosted platform, in an exported project and offline. Every
passage keeps the document name and a locator (page or row range) so answers can cite their
source.

Supported inputs: ``.txt``, ``.md``, ``.csv`` and — when ``pypdf`` is installed — ``.pdf``.
"""

from __future__ import annotations

import csv
import io
import json
import math
import re
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Iterable

SUPPORTED_EXTENSIONS = (".txt", ".md", ".csv", ".pdf")

_TOKEN_RE = re.compile(r"[^\W_]+", re.UNICODE)
_STOPWORDS = frozenset(
    "a an and are as at be but by for from has have how i if in into is it its of on or "
    "that the their them then there these they this to was were what when where which who "
    "why will with you your".split()
)


class IngestError(Exception):
    """A document could not be turned into text. The message is safe to show to a user."""


@dataclass
class Segment:
    """A contiguous piece of a document with a human-readable locator."""

    locator: str
    text: str


@dataclass
class Chunk:
    id: str
    doc_id: str
    document: str
    locator: str
    text: str


# ── Extraction ───────────────────────────────────────────────────────


def extension_of(filename: str) -> str:
    return Path(filename).suffix.lower()


def _decode_text(data: bytes, filename: str) -> str:
    if b"\x00" in data[:4096]:
        raise IngestError(f"'{filename}' looks like a binary file, not text.")
    for encoding in ("utf-8-sig", "utf-8"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return data.decode("latin-1")


def extract_segments(filename: str, data: bytes) -> list[Segment]:
    """Extract text from one uploaded file. Raises :class:`IngestError` on failure."""
    ext = extension_of(filename)
    if ext not in SUPPORTED_EXTENSIONS:
        raise IngestError(
            f"Unsupported file type '{ext or filename}'. "
            f"Supported: {', '.join(SUPPORTED_EXTENSIONS)}."
        )
    if not data:
        raise IngestError(f"'{filename}' is empty.")
    if ext == ".pdf":
        segments = _extract_pdf(filename, data)
    elif ext == ".csv":
        segments = _extract_csv(filename, data)
    else:
        text = _decode_text(data, filename).replace("\r\n", "\n").replace("\r", "\n")
        segments = [Segment(locator="", text=text)]
    segments = [s for s in segments if s.text.strip()]
    if not segments:
        raise IngestError(f"No readable text was found in '{filename}'.")
    return segments


def _extract_pdf(filename: str, data: bytes) -> list[Segment]:
    try:
        from pypdf import PdfReader
    except ImportError as exc:  # pragma: no cover - depends on optional install
        raise IngestError(
            "PDF support is not installed. Install it with:  pip install pypdf"
        ) from exc
    try:
        reader = PdfReader(io.BytesIO(data))
        if getattr(reader, "is_encrypted", False):
            raise IngestError(f"'{filename}' is password protected and cannot be read.")
        segments = []
        for number, page in enumerate(reader.pages, start=1):
            text = (page.extract_text() or "").strip()
            if text:
                segments.append(Segment(locator=f"p. {number}", text=text))
    except IngestError:
        raise
    except Exception as exc:  # noqa: BLE001 - pypdf raises many types on corrupt files
        raise IngestError(f"'{filename}' could not be read as a PDF: {exc}") from exc
    if not segments:
        raise IngestError(f"'{filename}' contains no extractable text (it may be a scanned image).")
    return segments


def read_csv_rows(data: bytes, filename: str = "table.csv") -> tuple[list[str], list[list[str]]]:
    """Parse CSV bytes into ``(header, rows)``. Raises :class:`IngestError`."""
    text = _decode_text(data, filename)
    sample = text[:4096]
    try:
        dialect: Any = csv.Sniffer().sniff(sample, delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    try:
        rows = [
            row for row in csv.reader(io.StringIO(text), dialect) if any(c.strip() for c in row)
        ]
    except csv.Error as exc:
        raise IngestError(f"'{filename}' is not a valid CSV file: {exc}") from exc
    if not rows:
        raise IngestError(f"'{filename}' has no rows.")
    header = [h.strip() or f"column_{i + 1}" for i, h in enumerate(rows[0])]
    width = len(header)
    body = [(row + [""] * width)[:width] for row in rows[1:]]
    return header, body


def _extract_csv(filename: str, data: bytes, rows_per_segment: int = 25) -> list[Segment]:
    header, rows = read_csv_rows(data, filename)
    segments = [Segment(locator="columns", text="Columns: " + ", ".join(header))]
    for start in range(0, len(rows), rows_per_segment):
        block = rows[start : start + rows_per_segment]
        lines = [
            "; ".join(f"{name}: {value.strip()}" for name, value in zip(header, row))
            for row in block
        ]
        locator = f"rows {start + 1}-{start + len(block)}"
        segments.append(Segment(locator=locator, text="\n".join(lines)))
    return segments


# ── Chunking ─────────────────────────────────────────────────────────


def chunk_segments(
    segments: Iterable[Segment],
    *,
    doc_id: str,
    document: str,
    max_chars: int = 1200,
    overlap: int = 150,
) -> list[Chunk]:
    """Split segments into retrieval-sized chunks, preferring paragraph boundaries."""
    chunks: list[Chunk] = []
    for segment in segments:
        for piece in _split_text(segment.text, max_chars, overlap):
            chunks.append(
                Chunk(
                    id=f"{doc_id}:{len(chunks)}",
                    doc_id=doc_id,
                    document=document,
                    locator=segment.locator,
                    text=piece,
                )
            )
    return chunks


def _split_text(text: str, max_chars: int, overlap: int) -> list[str]:
    text = text.strip()
    if len(text) <= max_chars:
        return [text] if text else []
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
    pieces: list[str] = []
    current = ""
    for paragraph in paragraphs:
        if len(paragraph) > max_chars:
            if current:
                pieces.append(current)
                current = ""
            step = max(1, max_chars - overlap)
            for start in range(0, len(paragraph), step):
                pieces.append(paragraph[start : start + max_chars])
            continue
        candidate = f"{current}\n\n{paragraph}" if current else paragraph
        if len(candidate) > max_chars:
            pieces.append(current)
            tail = current[-overlap:] if overlap else ""
            current = f"{tail}\n\n{paragraph}" if tail else paragraph
            if len(current) > max_chars:
                current = paragraph
        else:
            current = candidate
    if current:
        pieces.append(current)
    return pieces


# ── Retrieval ────────────────────────────────────────────────────────


def tokenize(text: str) -> list[str]:
    return [
        t for t in (m.group(0).lower() for m in _TOKEN_RE.finditer(text)) if t not in _STOPWORDS
    ]


class KnowledgeIndex:
    """BM25 index over chunks. Cheap to build; safe to rebuild on every run."""

    K1 = 1.5
    B = 0.75

    def __init__(self, chunks: Iterable[Chunk | dict[str, Any]] = ()) -> None:
        self.chunks: list[Chunk] = [c if isinstance(c, Chunk) else Chunk(**c) for c in chunks]
        self._tokens = [tokenize(c.text + " " + c.document) for c in self.chunks]
        self._lengths = [len(t) for t in self._tokens]
        self._avg_len = (sum(self._lengths) / len(self._lengths)) if self._lengths else 0.0
        self._doc_freq: dict[str, int] = {}
        for tokens in self._tokens:
            for term in set(tokens):
                self._doc_freq[term] = self._doc_freq.get(term, 0) + 1

    def __len__(self) -> int:
        return len(self.chunks)

    # persistence ------------------------------------------------------
    @classmethod
    def load(cls, path: str | Path) -> "KnowledgeIndex":
        file = Path(path)
        if not file.exists():
            return cls()
        data = json.loads(file.read_text(encoding="utf-8"))
        return cls(data.get("chunks", []))

    def save(self, path: str | Path) -> None:
        file = Path(path)
        file.parent.mkdir(parents=True, exist_ok=True)
        payload = {"version": 1, "chunks": [asdict(c) for c in self.chunks]}
        file.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")

    # queries ----------------------------------------------------------
    def documents(self) -> list[dict[str, Any]]:
        seen: dict[str, dict[str, Any]] = {}
        for chunk in self.chunks:
            entry = seen.setdefault(
                chunk.doc_id,
                {
                    "doc_id": chunk.doc_id,
                    "document": chunk.document,
                    "passages": 0,
                    "characters": 0,
                },
            )
            entry["passages"] += 1
            entry["characters"] += len(chunk.text)
        return list(seen.values())

    def search(self, query: str, top_k: int = 4) -> list[tuple[Chunk, float]]:
        terms = tokenize(query)
        if not terms or not self.chunks:
            return []
        total = len(self.chunks)
        scores: list[tuple[float, int]] = []
        for index, tokens in enumerate(self._tokens):
            if not tokens:
                continue
            score = 0.0
            length_norm = 1 - self.B + self.B * (self._lengths[index] / (self._avg_len or 1.0))
            for term in terms:
                freq = tokens.count(term)
                if not freq:
                    continue
                df = self._doc_freq.get(term, 0)
                idf = math.log(1 + (total - df + 0.5) / (df + 0.5))
                score += idf * (freq * (self.K1 + 1)) / (freq + self.K1 * length_norm)
            if score > 0:
                scores.append((score, index))
        scores.sort(key=lambda pair: (-pair[0], pair[1]))
        return [(self.chunks[i], round(s, 4)) for s, i in scores[: max(1, top_k)]]

    def read(self, document: str, offset: int = 0, limit: int = 6000) -> tuple[str, int, str]:
        """Return ``(text, total_characters, resolved_document_name)`` for one document.

        ``document`` may be the exact name or a case-insensitive fragment of it.
        """
        wanted = document.strip().lower()
        names = {c.document for c in self.chunks}
        resolved = next((n for n in names if n.lower() == wanted), None)
        if resolved is None:
            matches = sorted(n for n in names if wanted and wanted in n.lower())
            if len(matches) == 1:
                resolved = matches[0]
        if resolved is None:
            raise KeyError(document)
        text = "\n\n".join(c.text for c in self.chunks if c.document == resolved)
        return text[offset : offset + limit], len(text), resolved


def build_index_from_files(files: Iterable[tuple[str, bytes]]) -> KnowledgeIndex:
    """Convenience for the exported CLI: index ``(filename, bytes)`` pairs."""
    chunks: list[Chunk] = []
    for number, (name, data) in enumerate(files):
        segments = extract_segments(name, data)
        chunks.extend(chunk_segments(segments, doc_id=f"doc{number}", document=name))
    return KnowledgeIndex(chunks)


__all__ = [
    "SUPPORTED_EXTENSIONS",
    "Chunk",
    "IngestError",
    "KnowledgeIndex",
    "Segment",
    "build_index_from_files",
    "chunk_segments",
    "extension_of",
    "extract_segments",
    "read_csv_rows",
    "tokenize",
]
