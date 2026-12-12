"""SPIKE-025: semantic pattern picker ranks the nearest library garment."""

from __future__ import annotations

import pytest
from pattern_ai.pattern_index import Candidate, PatternIndex, document, suggest
from pattern_ai.semantic import TfidfVectorizer, cosine, features

CATALOGUE = [
    Candidate(
        draft_id="zarapkar_a_line_frock",
        display_name="A-line frock for girls",
        garment_family="frock",
        description="Loose sleeveless girls' frock cut in one piece from shoulder to hem, no waist seam.",
        style_keywords=("a-line frock", "a line frock", "girls frock", "kids dress", "shift dress", "sleeveless"),
        measurement_labels=("Chest", "Full length"),
    ),
    Candidate(
        draft_id="zarapkar_gathered_frock",
        display_name="Gathered frock for girls",
        garment_family="frock",
        description="Girls' frock with a waist seam and a gathered skirt for fullness.",
        style_keywords=("gathered frock", "girls frock", "full skirt frock"),
        measurement_labels=("Chest", "Waist", "Full length"),
    ),
    Candidate(
        draft_id="zarapkar_straight_trouser",
        display_name="Straight trouser",
        garment_family="trouser",
        description="A straight-leg trouser with a waistband.",
        style_keywords=("trouser", "pants", "straight leg"),
        measurement_labels=("Waist", "Hip", "Inseam"),
    ),
    Candidate(
        draft_id="zarapkar_choli_blouse",
        display_name="Choli blouse",
        garment_family="blouse",
        description="A fitted saree blouse with darts.",
        style_keywords=("choli", "saree blouse", "fitted blouse"),
        measurement_labels=("Chest", "Waist", "Shoulder"),
    ),
]


@pytest.fixture
def index() -> PatternIndex:
    return PatternIndex.build(CATALOGUE)


def test_names_the_nearest_garment(index: PatternIndex) -> None:
    top = index.best("I want a loose A-line dress for a little girl")
    assert top is not None
    assert top.draft_id == "zarapkar_a_line_frock"
    assert top.score > 0.0


def test_spelling_and_joining_variants_still_match(index: PatternIndex) -> None:
    # No hyphen, and "frocks" plural: char n-grams carry the similarity.
    for q in ("aline frock", "a line frocks", "aline dress girl"):
        assert index.best(q).draft_id == "zarapkar_a_line_frock", q


def test_distinct_garments_are_told_apart(index: PatternIndex) -> None:
    assert index.best("straight leg pants with a waistband").draft_id == "zarapkar_straight_trouser"
    assert index.best("fitted saree blouse").draft_id == "zarapkar_choli_blouse"
    assert index.best("gathered full skirt frock").draft_id == "zarapkar_gathered_frock"


def test_family_filter_restricts_results(index: PatternIndex) -> None:
    res = index.search("dress", k=10, family="frock")
    assert res
    assert {s.garment_family for s in res} == {"frock"}
    assert "zarapkar_straight_trouser" not in {s.draft_id for s in res}


def test_shortlist_is_ranked_and_capped(index: PatternIndex) -> None:
    res = index.search("girls frock", k=2)
    assert len(res) == 2
    assert res[0].score >= res[1].score
    assert res[0].draft_id in {"zarapkar_a_line_frock", "zarapkar_gathered_frock"}


def test_matched_terms_explain_the_hit(index: PatternIndex) -> None:
    top = index.best("sleeveless a-line frock")
    assert "frock" in top.matched_terms
    assert any(t in top.matched_terms for t in ("sleeveless", "line", "a"))


def test_results_are_deterministic(index: PatternIndex) -> None:
    a = index.search("girls frock dress", k=4)
    b = index.search("girls frock dress", k=4)
    assert [(s.draft_id, s.score) for s in a] == [(s.draft_id, s.score) for s in b]


def test_unrelated_query_can_return_nothing_above_threshold(index: PatternIndex) -> None:
    assert index.search("quantum financial spreadsheet", k=5, min_score=0.05) == []


def test_empty_query_returns_empty(index: PatternIndex) -> None:
    assert index.search("", k=5) == []
    assert index.best("   ") is None


def test_k_is_bounded(index: PatternIndex) -> None:
    with pytest.raises(ValueError, match="k must be"):
        index.search("frock", k=0)


def test_document_weights_name_and_keywords(index: PatternIndex) -> None:
    doc = document(CATALOGUE[0])
    # Name and keyword fields are repeated more than the description.
    assert doc.count("A-line frock for girls") == 3
    assert "Full length" in doc  # measurement labels add recall


def test_suggest_convenience_matches_index() -> None:
    via_helper = suggest(CATALOGUE, "a-line girls frock", k=3)
    via_index = PatternIndex.build(CATALOGUE).search("a-line girls frock", k=3)
    assert [s.draft_id for s in via_helper] == [s.draft_id for s in via_index]


def test_idf_downweights_ubiquitous_terms() -> None:
    # "frock" is in most docs, "choli" in one: choli must carry more idf weight.
    docs = [document(c) for c in CATALOGUE]
    v = TfidfVectorizer.fit(docs)
    assert v.idf["w:choli"] > v.idf["w:frock"]


def test_cosine_of_identical_unit_vectors_is_one() -> None:
    v = TfidfVectorizer.fit([document(c) for c in CATALOGUE])
    vec = v.embed_document("a-line frock")
    assert cosine(vec, vec) == pytest.approx(1.0, abs=1e-9)


def test_features_include_words_bigrams_and_char_ngrams() -> None:
    f = set(features("a-line frock"))
    assert "w:line" in f and "w:frock" in f
    assert "b:a_line" in f  # bigram across the words
    assert any(t.startswith("c3:") for t in f)
