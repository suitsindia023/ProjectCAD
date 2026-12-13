"""Grade a pattern across sizes (SPIKE-026).

The client wants each library pattern available in a range of sizes ("five A-line
dresses, all graded"). The kernel already drafts a pattern exactly from a set of
measurements, so grading here means producing the measurement set for each size
and letting the kernel re-draft — rather than nudging points by grade increments,
which would duplicate what the parametric draft already does correctly.

A *size chart* is a small data file: an ordered list of sizes, a base size, and a
per-measurement increment in millimetres added for each step away from the base.
Graded measurements are the garment's base example plus those offsets, so a chart
written in body terms (chest, waist, …) grades any garment that uses those codes;
codes the chart does not mention stay at the base and are reported as ungraded.

Charts are sample data: each carries a ``status`` and a ``note``, and nothing here
treats them as verified. A pattern maker confirms the increments before use, the
same way drafts stay ``internal_prototype`` until reviewed.
"""

from __future__ import annotations

import json
import pathlib
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

# A graded measurement never drops to zero or below, however small the size.
_MIN_MM = 10.0


@dataclass(frozen=True)
class SizeChart:
    name: str
    display_name: str
    sizes: tuple[str, ...]
    base_size: str
    increments_mm: Mapping[str, float]
    status: str
    note: str

    def __post_init__(self) -> None:
        if self.base_size not in self.sizes:
            raise ValueError(f"base size {self.base_size!r} is not in sizes {self.sizes}")
        if len(set(self.sizes)) != len(self.sizes):
            raise ValueError("sizes must be unique")

    def step_from_base(self, size: str) -> int:
        """How many size steps ``size`` is from the base (negative = smaller)."""
        return self.sizes.index(size) - self.sizes.index(self.base_size)

    @classmethod
    def from_dict(cls, d: Mapping[str, object]) -> SizeChart:
        raw_sizes = d.get("sizes", ())
        sizes = tuple(str(s) for s in raw_sizes) if isinstance(raw_sizes, (list, tuple)) else ()
        if not sizes:
            raise ValueError("size chart has no sizes")
        raw_inc = d.get("increments_mm", {})
        inc = {str(k): float(v) for k, v in raw_inc.items()} if isinstance(raw_inc, Mapping) else {}
        return cls(
            name=str(d["name"]),
            display_name=str(d.get("display_name", d["name"])),
            sizes=sizes,
            base_size=str(d["base_size"]),
            increments_mm=inc,
            status=str(d.get("status", "sample_unverified")),
            note=str(d.get("note", "")),
        )


@dataclass(frozen=True)
class GradedSize:
    size: str
    measurements_mm: Mapping[str, float]
    graded_codes: tuple[str, ...]  # codes a chart increment moved
    ungraded_codes: tuple[str, ...]  # codes held at the base (chart is silent)


def load_size_charts(directory: pathlib.Path) -> dict[str, SizeChart]:
    """Load every ``*.json`` size chart in a directory. Missing directory → none."""
    charts: dict[str, SizeChart] = {}
    if not directory.is_dir():
        return charts
    for path in sorted(directory.glob("*.json")):
        chart = SizeChart.from_dict(json.loads(path.read_text(encoding="utf-8")))
        charts[chart.name] = chart
    return charts


def grade_measurements(base_mm: Mapping[str, float], chart: SizeChart, size: str) -> GradedSize:
    """The garment's measurements at ``size``: base example plus the chart's offsets."""
    if size not in chart.sizes:
        raise ValueError(f"unknown size {size!r} for chart {chart.name!r}")
    steps = chart.step_from_base(size)
    out: dict[str, float] = {}
    graded: list[str] = []
    ungraded: list[str] = []
    for code, base in base_mm.items():
        inc = chart.increments_mm.get(code)
        if inc:  # a non-zero increment actually grades this code
            out[code] = max(_MIN_MM, round(base + steps * inc, 1))
            graded.append(code)
        else:
            out[code] = float(base)
            ungraded.append(code)
    return GradedSize(size=size, measurements_mm=out, graded_codes=tuple(graded), ungraded_codes=tuple(ungraded))


def grade_all(base_mm: Mapping[str, float], chart: SizeChart) -> list[GradedSize]:
    """The garment graded across every size in the chart, smallest first."""
    return [grade_measurements(base_mm, chart, s) for s in chart.sizes]


def coverage(base_codes: Sequence[str], chart: SizeChart) -> tuple[tuple[str, ...], tuple[str, ...]]:
    """Split a garment's measurement codes into (graded by this chart, not graded)."""
    graded = tuple(c for c in base_codes if chart.increments_mm.get(c))
    ungraded = tuple(c for c in base_codes if not chart.increments_mm.get(c))
    return graded, ungraded
