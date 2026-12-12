"""Lightweight text vectors for semantic pattern retrieval (SPIKE-025).

The product picks the garment pattern nearest to a customer's free-text request,
rather than only matching keywords. That needs text turned into vectors and
compared by cosine similarity (the retrieval half of a RAG pipeline).

This module provides that with **no external dependency and no model download**,
so it runs in workstation mode on a laptop exactly as it does in the cloud. Each
text becomes a *sparse* TF-IDF vector over:

* word unigrams and bigrams — meaning ("a line dress", "puff sleeve");
* character 3- and 4-grams — robustness to spelling and joining
  ("a-line" / "aline" / "a line", "frock" / "frocks").

Vectors are plain ``dict[str, float]``, L2-normalised, so cosine similarity is a
sparse dot product. For a catalogue of tens to a few hundred garments this is
instant and fully deterministic, which keeps the goldens stable.

``Embedder`` is a protocol: a neural backend (sentence-transformers, an embedding
API) can replace :class:`TfidfVectorizer` later without changing callers. Such a
backend would return dense vectors; :func:`cosine` works the same on either once
they are expressed as sparse dicts, and a dense backend would carry its own
cosine. The default stays local so the laptop needs nothing installed.
"""

from __future__ import annotations

import math
import re
from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Protocol, runtime_checkable

Vector = dict[str, float]

_WORD = re.compile(r"[a-z0-9]+")


def _words(text: str) -> list[str]:
    return _WORD.findall(text.lower())


def _char_ngrams(word: str, sizes: Iterable[int]) -> list[str]:
    # Pad so prefixes and suffixes are distinct features ("#frock", "frock#").
    padded = f"#{word}#"
    grams: list[str] = []
    for n in sizes:
        if len(padded) >= n:
            grams += [f"c{n}:{padded[i : i + n]}" for i in range(len(padded) - n + 1)]
    return grams


def features(text: str) -> list[str]:
    """The raw (unweighted) feature tokens of a text: words, bigrams, char n-grams."""
    words = _words(text)
    out: list[str] = [f"w:{w}" for w in words]
    out += [f"b:{a}_{b}" for a, b in zip(words, words[1:], strict=False)]
    for w in words:
        out += _char_ngrams(w, (3, 4))
    return out


def cosine(a: Vector, b: Vector) -> float:
    """Cosine similarity of two sparse, L2-normalised vectors (their dot product)."""
    if len(a) > len(b):
        a, b = b, a
    return sum(w * b.get(t, 0.0) for t, w in a.items())


@runtime_checkable
class Embedder(Protocol):
    """Turns texts into comparable vectors. The default is :class:`TfidfVectorizer`.

    A replacement (neural model, embedding API) implements the same two calls and
    can be passed wherever an ``Embedder`` is accepted.
    """

    def embed_document(self, text: str) -> Vector: ...

    def embed_query(self, text: str) -> Vector: ...


@dataclass(frozen=True)
class TfidfVectorizer:
    """A TF-IDF vectoriser fitted on the catalogue's own documents.

    ``idf`` is learned once from the documents so that terms common to every
    garment (``dress``, ``cut``) weigh little and distinctive ones weigh more.
    Queries are embedded with the same vocabulary and idf, so a query term the
    catalogue never uses simply contributes nothing.
    """

    idf: dict[str, float]
    doc_count: int

    @classmethod
    def fit(cls, documents: Sequence[str]) -> TfidfVectorizer:
        n = len(documents)
        df: Counter[str] = Counter()
        for doc in documents:
            df.update(set(features(doc)))
        # Smoothed idf, always positive so a term shared by every doc still counts a little.
        idf = {t: math.log((n + 1) / (c + 1)) + 1.0 for t, c in df.items()}
        return cls(idf=idf, doc_count=n)

    def _vector(self, text: str, *, known_only: bool) -> Vector:
        tf = Counter(features(text))
        raw: Vector = {}
        for term, count in tf.items():
            idf = self.idf.get(term)
            if idf is None:
                if known_only:
                    continue
                # Unseen term at query time: a mild default weight so near-misses still score.
                idf = math.log(self.doc_count + 1) + 1.0
            # Sublinear term frequency damps repeated words.
            raw[term] = (1.0 + math.log(count)) * idf
        norm = math.sqrt(sum(w * w for w in raw.values()))
        if norm == 0.0:
            return {}
        return {t: w / norm for t, w in raw.items()}

    def embed_document(self, text: str) -> Vector:
        return self._vector(text, known_only=True)

    def embed_query(self, text: str) -> Vector:
        # Queries may use words outside the catalogue vocabulary; keep them.
        return self._vector(text, known_only=False)
