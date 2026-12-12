"""Semantic pattern picker over the garment catalogue (SPIKE-025).

This is the retrieval step the client asked for: given a customer's free-text
request ("a loose A-line dress for a little girl"), return the library patterns
nearest to it, ranked, so the next step can take the closest one and adapt it to
the customer's measurements (made-to-measure).

It builds one searchable *document* per garment from its manifest — the display
name, style keywords, family, description and measurement labels, each weighted
by how strongly it identifies the garment — embeds them with an
:class:`~pattern_ai.semantic.Embedder` (the local TF-IDF vectoriser by default),
and ranks by cosine similarity. The index holds only manifest text, never book
text, so it carries no rights-restricted content.

The picker only *proposes* patterns; it never drafts or alters geometry, and the
usual structured checks (family, required measurements, ranges) still run before
anything is drafted. A ``family`` filter is available for when the garment type
is already known and only the closest variant is wanted.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from .semantic import Embedder, TfidfVectorizer, Vector, cosine


@dataclass(frozen=True)
class Candidate:
    """The minimum a garment must expose to be indexed (``GarmentDraft`` fits)."""

    draft_id: str
    display_name: str
    garment_family: str
    description: str
    style_keywords: tuple[str, ...]
    measurement_labels: tuple[str, ...] = ()


@dataclass(frozen=True)
class Suggestion:
    draft_id: str
    display_name: str
    garment_family: str
    score: float
    matched_terms: tuple[str, ...]


# How many times each field is repeated in the document, i.e. how strongly it
# identifies the garment. The name and keywords are what customers say; the
# description and measurement labels add recall without drowning them out.
_WEIGHTS = (("display_name", 3), ("style_keywords", 3), ("garment_family", 2), ("description", 1), ("measurements", 1))


def document(c: Candidate) -> str:
    parts: list[str] = []
    fields = {
        "display_name": c.display_name,
        "style_keywords": " ".join(c.style_keywords),
        "garment_family": c.garment_family,
        "description": c.description,
        "measurements": " ".join(c.measurement_labels),
    }
    for name, weight in _WEIGHTS:
        value = fields[name].strip()
        if value:
            parts += [value] * weight
    return " . ".join(parts)


def _to_candidate(g: object) -> Candidate:
    if isinstance(g, Candidate):
        return g
    labels = tuple(getattr(m, "label", "") for m in getattr(g, "measurements", ()))
    return Candidate(
        draft_id=g.draft_id,  # type: ignore[attr-defined]
        display_name=g.display_name,  # type: ignore[attr-defined]
        garment_family=g.garment_family,  # type: ignore[attr-defined]
        description=getattr(g, "description", ""),
        style_keywords=tuple(getattr(g, "style_keywords", ())),
        measurement_labels=labels,
    )


class PatternIndex:
    """A built, queryable index of catalogue garments."""

    def __init__(self, candidates: Sequence[Candidate], embedder: Embedder, vectors: Sequence[Vector]) -> None:
        self._candidates = tuple(candidates)
        self._embedder = embedder
        self._vectors = tuple(vectors)

    @classmethod
    def build(cls, catalogue: Sequence[object], embedder: Embedder | None = None) -> PatternIndex:
        candidates = [_to_candidate(g) for g in catalogue]
        docs = [document(c) for c in candidates]
        emb = embedder or TfidfVectorizer.fit(docs)
        vectors = [emb.embed_document(d) for d in docs]
        return cls(candidates, emb, vectors)

    def __len__(self) -> int:
        return len(self._candidates)

    def search(self, text: str, k: int = 5, *, family: str | None = None, min_score: float = 0.0) -> list[Suggestion]:
        """Return up to ``k`` garments nearest to ``text``, most similar first.

        ``family`` restricts to one garment family; ``min_score`` drops weak
        matches (cosine is in ``[0, 1]``). Ties break on ``draft_id`` so the order
        is stable.
        """
        if not 1 <= k <= 100:
            raise ValueError("k must be in 1..100")
        q = self._embedder.embed_query(text)
        if not q:
            return []
        q_terms = set(q)
        out: list[Suggestion] = []
        for cand, vec in zip(self._candidates, self._vectors, strict=True):
            if family is not None and cand.garment_family != family:
                continue
            score = cosine(q, vec)
            if score <= min_score:
                continue
            matched = _readable_terms(q_terms & set(vec))
            out.append(
                Suggestion(
                    draft_id=cand.draft_id,
                    display_name=cand.display_name,
                    garment_family=cand.garment_family,
                    score=round(score, 6),
                    matched_terms=matched,
                )
            )
        out.sort(key=lambda s: (-s.score, s.draft_id))
        return out[:k]

    def best(self, text: str, *, family: str | None = None, min_score: float = 0.0) -> Suggestion | None:
        top = self.search(text, k=1, family=family, min_score=min_score)
        return top[0] if top else None


def _readable_terms(shared: set[str]) -> tuple[str, ...]:
    """The whole words behind the shared features, for a human-readable 'why'."""
    words = sorted({t[2:] for t in shared if t.startswith("w:")})
    return tuple(words)


def suggest(catalogue: Sequence[object], text: str, k: int = 5, *, family: str | None = None) -> list[Suggestion]:
    """Convenience: build an index for ``catalogue`` and search it once."""
    return PatternIndex.build(catalogue).search(text, k, family=family)
