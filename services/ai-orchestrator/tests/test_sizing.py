"""SPIKE-026: grade a pattern across sizes from a size chart."""

from __future__ import annotations

import json
import pathlib

import pytest
from pattern_ai.sizing import (
    SizeChart,
    coverage,
    grade_all,
    grade_measurements,
    load_size_charts,
)

CHART = SizeChart.from_dict(
    {
        "name": "kids",
        "display_name": "Kids (sample)",
        "sizes": ["2y", "4y", "6y", "8y"],
        "base_size": "4y",
        "increments_mm": {"chest": 40, "full_length": 70, "belt_width": 0},
        "status": "sample_unverified",
        "note": "sample",
    }
)
BASE = {"chest": 560.0, "full_length": 460.0, "belt_width": 30.0}


def test_base_size_is_the_example_unchanged() -> None:
    g = grade_measurements(BASE, CHART, "4y")
    assert g.measurements_mm == BASE


def test_larger_and_smaller_sizes_step_by_the_increment() -> None:
    assert grade_measurements(BASE, CHART, "6y").measurements_mm["chest"] == 600.0  # +1 step
    assert grade_measurements(BASE, CHART, "8y").measurements_mm["chest"] == 640.0  # +2 steps
    assert grade_measurements(BASE, CHART, "2y").measurements_mm["chest"] == 520.0  # -1 step
    assert grade_measurements(BASE, CHART, "8y").measurements_mm["full_length"] == 600.0


def test_zero_increment_and_unlisted_codes_hold_at_base() -> None:
    g = grade_measurements(BASE, CHART, "8y")
    assert g.measurements_mm["belt_width"] == 30.0  # increment 0 → ungraded
    assert "belt_width" in g.ungraded_codes
    assert set(g.graded_codes) == {"chest", "full_length"}


def test_measurements_never_go_non_positive() -> None:
    tiny = SizeChart.from_dict({"name": "t", "sizes": ["s", "m"], "base_size": "m", "increments_mm": {"chest": 1000}})
    # base 560 at "s" is one step below "m": 560 - 1000 would be negative → clamped.
    assert grade_measurements({"chest": 560.0}, tiny, "s").measurements_mm["chest"] >= 10.0


def test_grade_all_covers_every_size_in_order() -> None:
    graded = grade_all(BASE, CHART)
    assert [g.size for g in graded] == ["2y", "4y", "6y", "8y"]
    assert [g.measurements_mm["chest"] for g in graded] == [520.0, 560.0, 600.0, 640.0]


def test_coverage_splits_graded_from_ungraded() -> None:
    graded, ungraded = coverage(["chest", "full_length", "belt_width", "neck"], CHART)
    assert set(graded) == {"chest", "full_length"}
    assert set(ungraded) == {"belt_width", "neck"}  # belt_width inc 0, neck absent


def test_unknown_size_is_rejected() -> None:
    with pytest.raises(ValueError, match="unknown size"):
        grade_measurements(BASE, CHART, "99y")


def test_base_size_must_be_listed() -> None:
    with pytest.raises(ValueError, match="base size"):
        SizeChart.from_dict({"name": "x", "sizes": ["a", "b"], "base_size": "z", "increments_mm": {}})


def test_load_size_charts_reads_directory(tmp_path: pathlib.Path) -> None:
    (tmp_path / "a.json").write_text(
        json.dumps({"name": "a", "sizes": ["s", "m", "l"], "base_size": "m", "increments_mm": {"chest": 50}})
    )
    charts = load_size_charts(tmp_path)
    assert set(charts) == {"a"}
    assert charts["a"].step_from_base("l") == 1


def test_load_size_charts_missing_dir_is_empty(tmp_path: pathlib.Path) -> None:
    assert load_size_charts(tmp_path / "nope") == {}


def test_shipped_sample_chart_is_valid() -> None:
    root = pathlib.Path(__file__).resolve().parents[3]
    charts = load_size_charts(root / "fixtures" / "size_charts")
    assert "kids_frocks" in charts
    chart = charts["kids_frocks"]
    assert chart.status == "sample_unverified"  # not presented as verified
    # It grades a real A-line frock base without error across all sizes.
    base = json.loads((root / "fixtures/drafts/zarapkar_a_line_frock/inputs_book_example.json").read_text())[
        "measurements_mm"
    ]
    graded = grade_all({k: float(v) for k, v in base.items()}, chart)
    assert len(graded) == len(chart.sizes)
    chests = [g.measurements_mm["chest"] for g in graded]
    assert chests == sorted(chests)  # monotonic across sizes
