//! Draft language: constructions, dimension checks, references, inputs and budgets.
//! All drafts here are synthetic geometry tests with no tailoring meaning.

use pattern_draft::{
    evaluate, parse, run, DraftError, DraftInputs, Identity, PointEdit, INPUTS_SCHEMA,
};
use std::collections::BTreeMap;

const HEAD: &str = "draft test_draft version 1\ngarment test_family\nstatus internal_prototype\n";
const SQUARE: &str = "piece panel \"Panel\" quantity 1 mirror none\n  line a b\n  line b c\n  line c d\n  line d a\n  grain a d fixed\nend\n";

fn inputs(m: &[(&str, f64)], p: &[(&str, f64)]) -> DraftInputs {
    DraftInputs {
        schema_version: INPUTS_SCHEMA.into(),
        measurements_mm: m.iter().map(|(k, v)| (k.to_string(), *v)).collect(),
        params_mm: p.iter().map(|(k, v)| (k.to_string(), *v)).collect(),
        point_edits: Vec::new(),
        scalar_overrides: BTreeMap::new(),
    }
}

fn square(extra: &str) -> String {
    format!(
        "{HEAD}input w\npoint a = origin\npoint b = a right w\npoint c = b up w\npoint d = a up w\n{extra}{SQUARE}"
    )
}

fn points(src: &str, inp: &DraftInputs) -> BTreeMap<String, (f64, f64)> {
    let d = parse(src).unwrap();
    evaluate(&d, inp, &pattern_domain::ToleranceProfile::synthetic_dev())
        .unwrap()
        .points
        .into_iter()
        .map(|(n, p)| (n, (p.x, p.y)))
        .collect()
}

fn err(src: &str, inp: &DraftInputs) -> DraftError {
    match parse(src) {
        Err(e) => e,
        Ok(d) => match evaluate(&d, inp, &pattern_domain::ToleranceProfile::synthetic_dev()) {
            Err(e) => e,
            Ok(ev) => pattern_draft::build(
                &d,
                &ev,
                &Identity::default(),
                &pattern_domain::ToleranceProfile::synthetic_dev(),
            )
            .expect_err("expected an error"),
        },
    }
}

fn close(a: (f64, f64), b: (f64, f64)) {
    assert!(
        (a.0 - b.0).abs() < 1e-9 && (a.1 - b.1).abs() < 1e-9,
        "{a:?} != {b:?}"
    );
}

#[test]
fn constructions_compute_expected_points() {
    let src = square(
        "let half = w / 2\n\
         point m = midpoint a c\n\
         point e = along a c 10mm\n\
         point f = extend a b 2cm\n\
         point g = bisector b a d 10mm\n\
         point h = intersect a c b d\n\
         point i = xy b d\n\
         point k = normal a b m half\n\
         point l = a left min(w, 30mm) + max(1cm, 5mm) - -2mm * 1\n",
    );
    let p = points(&src, &inputs(&[("w", 100.0)], &[]));
    let r = 0.5_f64.sqrt();
    close(p["m"], (50.0, 50.0));
    close(p["e"], (10.0 * r, 10.0 * r));
    close(p["f"], (120.0, 0.0));
    close(p["g"], (10.0 * r, 10.0 * r));
    close(p["h"], (50.0, 50.0));
    close(p["i"], (100.0, 100.0));
    close(p["k"], (50.0, 100.0));
    close(p["l"], (-42.0, 0.0));
}

#[test]
fn circle_line_takes_the_far_solution() {
    let src = format!(
        "{HEAD}input w\npoint a = origin\npoint b = a right w\npoint c = b up w\npoint d = a up w\npoint j = circle_line a 130mm d c\n{SQUARE}"
    );
    let p = points(&src, &inputs(&[("w", 100.0)], &[]));
    // On y = 100 at distance 130 from the origin: x = +sqrt(130^2 - 100^2), the
    // solution farthest along d->c (the other is negative x).
    close(p["j"], (6900.0_f64.sqrt(), 100.0));
    let src = src.replace("130mm", "50mm");
    assert!(err(&src, &inputs(&[("w", 100.0)], &[]))
        .to_string()
        .contains("does not reach"));
}

#[test]
fn units_and_dimensions_are_enforced() {
    let i = inputs(&[("w", 100.0)], &[]);
    // Adding a plain number to a length.
    let e = err(&square("point x = a right w + 4\n"), &i);
    assert!(
        e.to_string().contains("cannot add a length and a number"),
        "{e}"
    );
    // A plain number where a length is required.
    let e = err(&square("point x = a right 4\n"), &i);
    assert!(e.to_string().contains("expected a length"), "{e}");
    // Area is not a length.
    let e = err(&square("point x = a right w * w\n"), &i);
    assert!(e.to_string().contains("area"), "{e}");
    // cm literals are converted to mm.
    let p = points(&square("point x = a right 2.5cm\n"), &i);
    close(p["x"], (25.0, 0.0));
    // Division by zero.
    let e = err(&square("point x = a right w / (w - w) * 1mm\n"), &i);
    assert!(
        e.to_string().contains("division by zero") || e.to_string().contains("expected a length"),
        "{e}"
    );
    let e = err(
        &square("let z = w - w\npoint x = a right w / (z / 1mm)\n"),
        &i,
    );
    assert!(e.to_string().contains("division by zero"), "{e}");
}

#[test]
fn references_must_be_defined_earlier_and_once() {
    let i = inputs(&[("w", 100.0)], &[]);
    let e = err(
        &square("point x = midpoint a later\npoint later = origin\n"),
        &i,
    );
    assert!(e.to_string().contains("not defined above"), "{e}");
    let e = err(&square("point a = origin\n"), &i);
    assert!(e.to_string().contains("already defined"), "{e}");
    let e = err(&square("let w = 3mm\n"), &i);
    assert!(e.to_string().contains("already defined"), "{e}");
    let e = err(&square("point up = origin\n"), &i);
    assert!(e.to_string().contains("reserved"), "{e}");
    let e = err(&square("point Bad = origin\n"), &i);
    assert!(e.to_string().contains("lower-case"), "{e}");
}

#[test]
fn degenerate_constructions_are_refused() {
    let i = inputs(&[("w", 100.0)], &[]);
    let e = err(&square("point x = along a a 1mm\n"), &i);
    assert!(e.to_string().contains("coincide"), "{e}");
    let e = err(&square("point x = intersect a b d c\n"), &i);
    assert!(e.to_string().contains("parallel"), "{e}");
    let e = err(
        &square("point o = a left w\npoint x = bisector b a o 1mm\n"),
        &i,
    );
    assert!(e.to_string().contains("bisector"), "{e}");
    let e = err(&square("point x = a right 200000mm\n"), &i);
    assert!(e.to_string().contains("coordinate budget"), "{e}");
}

#[test]
fn inputs_are_strict_and_values_never_echoed() {
    let src = format!("{HEAD}input w range 10cm..20cm\nparam k range 1cm..2cm\npoint a = origin\npoint b = a right w + k\npoint c = b up w\npoint d = a up w\n{SQUARE}");
    // Missing measurement.
    let e = err(&src, &inputs(&[], &[("k", 15.0)]));
    assert!(e.to_string().contains("'w' is required"), "{e}");
    // Parameters have no default.
    let e = err(&src, &inputs(&[("w", 150.0)], &[]));
    assert!(e.to_string().contains("chosen explicitly"), "{e}");
    // Out of the declared range — and the value itself is not in the message.
    let e = err(&src, &inputs(&[("w", 987.25)], &[("k", 15.0)]));
    assert!(
        e.to_string().contains("outside the range") && !e.to_string().contains("987"),
        "{e}"
    );
    let e = err(&src, &inputs(&[("w", 150.0)], &[("k", 25.0)]));
    assert!(e.to_string().contains("parameter 'k'"), "{e}");
    // Unknown extras are refused.
    let e = err(
        &src,
        &inputs(&[("w", 150.0), ("extra", 1.0)], &[("k", 15.0)]),
    );
    assert!(e.to_string().contains("not used"), "{e}");
    let e = err(&src, &inputs(&[("w", 150.0)], &[("k", 15.0), ("q", 1.0)]));
    assert!(e.to_string().contains("not declared"), "{e}");
    // Non-positive measurements.
    let e = err(&src, &inputs(&[("w", -1.0)], &[("k", 15.0)]));
    assert!(e.to_string().contains("positive"), "{e}");
    // Wrong schema and malformed JSON (no values echoed).
    let mut bad = inputs(&[("w", 150.0)], &[("k", 15.0)]);
    bad.schema_version = "other".into();
    assert!(err(&src, &bad).to_string().contains("schema_version"));
    let e = pattern_draft::parse_inputs(
        br#"{"schema_version":"pattern-draft-inputs/0.1","measurements_mm":{"w":"123456"}}"#,
    )
    .unwrap_err();
    assert!(!e.to_string().contains("123456"), "{e}");
    // Valid case passes.
    run(
        &src,
        &inputs(&[("w", 150.0)], &[("k", 15.0)]),
        &Identity::default(),
    )
    .unwrap();
}

#[test]
fn only_internal_prototypes_are_accepted() {
    let i = inputs(&[("w", 100.0)], &[]);
    let src = square("").replace("status internal_prototype", "status production");
    assert!(matches!(err(&src, &i), DraftError::Status(_)));
    let src = square("").replace("status internal_prototype\n", "");
    assert!(err(&src, &i).to_string().contains("missing 'status'"));
    // Output is production-blocked.
    let (project, report) = run(&square(""), &i, &Identity::default()).unwrap();
    assert!(project.is_synthetic());
    assert_eq!(report.validation_findings, vec!["M1.RESTRICTION.SYNTHETIC"]);
}

#[test]
fn outlines_must_be_continuous_and_pieces_complete() {
    let i = inputs(&[("w", 100.0)], &[]);
    let src = square("").replace("  line c d\n", "  line c a\n");
    assert!(err(&src, &i).to_string().contains("not continuous"));
    let src = square("").replace("  grain a d fixed\n", "");
    assert!(err(&src, &i).to_string().contains("grain"));
    let src = square("").replace("grain a d fixed", "grain a d");
    assert!(err(&src, &i).to_string().contains("explicit policy"));
    let src = square("").replace("end\n", "");
    assert!(err(&src, &i).to_string().contains("missing its 'end'"));
    let src = square("").replace("  line d a\n", "  line d a\n  notch n x\n");
    assert!(
        err(&src, &i).to_string().contains("not defined")
            || err(&src, &i).to_string().contains("outline")
    );
    let src = square("point x = origin\n").replace("  line d a\n", "  line d a\n  notch n x\n");
    assert!(err(&src, &i).to_string().contains("outline point"));
    let src = format!("{HEAD}input w\n");
    assert!(err(&src, &i).to_string().contains("at least one piece"));
}

#[test]
fn curves_produce_smooth_beziers_and_report_lengths() {
    let src = format!(
        "{HEAD}input w\npoint a = origin\npoint b = a right w\npoint c = b up w\npoint d = a up w\npoint m = midpoint a b\npoint n = m down 1cm\n\
piece panel \"Panel\" quantity 1 mirror none\n  curve a n b start down end up\n  line b c\n  line c d\n  line d a\n  grain a d fixed\nend\n\
measure bottom panel a b\nmeasure all panel a a\n"
    );
    let (project, report) = run(&src, &inputs(&[("w", 100.0)], &[]), &Identity::default()).unwrap();
    let piece = &project.pieces[0];
    let curves = piece
        .segments
        .iter()
        .filter(|s| {
            matches!(
                s.geometry,
                pattern_domain::SegmentGeometry::CubicBezier { .. }
            )
        })
        .count();
    assert_eq!(curves, 2);
    let bottom = report
        .measures
        .iter()
        .find(|m| m.code == "bottom")
        .unwrap()
        .length_mm;
    assert!(bottom > 100.0 && bottom < 130.0, "{bottom}");
    let all = report
        .measures
        .iter()
        .find(|m| m.code == "all")
        .unwrap()
        .length_mm;
    assert!((all - report.pieces[0].perimeter_mm).abs() < 1e-9);
    // Outline orientation is detected (this loop runs counter-clockwise).
    assert_eq!(
        piece.sew_perimeter.orientation,
        pattern_domain::Orientation::CounterClockwise
    );
}

#[test]
fn clockwise_outline_is_recorded_as_clockwise() {
    let src = square("").replace(
        "  line a b\n  line b c\n  line c d\n  line d a\n",
        "  line a d\n  line d c\n  line c b\n  line b a\n",
    );
    let (project, _) = run(&src, &inputs(&[("w", 100.0)], &[]), &Identity::default()).unwrap();
    assert_eq!(
        project.pieces[0].sew_perimeter.orientation,
        pattern_domain::Orientation::Clockwise
    );
}

#[test]
fn syntax_errors_carry_line_numbers_and_budgets_hold() {
    let i = inputs(&[("w", 100.0)], &[]);
    let src = square("point x = a right (w\n");
    match err(&src, &i) {
        DraftError::Syntax { line, .. } => assert_eq!(line, 9),
        other => panic!("{other}"),
    }
    assert!(err("garment x\n", &i)
        .to_string()
        .contains("first statement"));
    assert!(err(&square("frobnicate\n"), &i)
        .to_string()
        .contains("unknown statement"));
    let deep = format!("let z = {}w{}\n", "(".repeat(40), ")".repeat(40));
    assert!(err(&square(&deep), &i).to_string().contains("too deep"));
    let long = format!("let z = w{}\n", " + w".repeat(200));
    assert!(matches!(err(&square(&long), &i), DraftError::Budget(_)));
    let many = "let z = w\n".repeat(5000);
    assert!(matches!(parse(&many), Err(DraftError::Budget(_))));
    assert!(err(&square("source \"\x07\"\n"), &i)
        .to_string()
        .contains("control"));
}

#[test]
fn evaluation_is_deterministic() {
    let i = inputs(&[("w", 123.456)], &[]);
    let a = run(
        &square("point m = bisector b a d w / 3\n"),
        &i,
        &Identity::default(),
    )
    .unwrap();
    let b = run(
        &square("point m = bisector b a d w / 3\n"),
        &i,
        &Identity::default(),
    )
    .unwrap();
    assert_eq!(
        serde_json::to_vec(&a.0).unwrap(),
        serde_json::to_vec(&b.0).unwrap()
    );
    assert_eq!(a.1, b.1);
}

// ---------------------------------------------------------------- allowances (SPIKE-002)

fn sq_with(piece_extra: &str) -> String {
    square("").replace(
        "  grain a d fixed\n",
        &format!("{piece_extra}  grain a d fixed\n"),
    )
}

fn area_of(project: &pattern_domain::PatternProject) -> (f64, f64) {
    let tol = pattern_domain::ToleranceProfile::synthetic_dev();
    let p = &project.pieces[0];
    let sew = pattern_geometry::loops::loop_signed_area(p, &p.sew_perimeter, &tol)
        .unwrap()
        .abs();
    let cut = pattern_geometry::offset::cut_line(p, &tol)
        .unwrap()
        .unwrap();
    (sew, pattern_geometry::offset::polygon_area(&cut))
}

#[test]
fn included_allowance_moves_the_sewing_line_inside_the_drafted_line() {
    let src = sq_with("  allowance a a 10mm included\n");
    let (project, report) = run(&src, &inputs(&[("w", 100.0)], &[]), &Identity::default()).unwrap();
    let (sew, cut) = area_of(&project);
    assert!((sew - 6400.0).abs() < 1e-6, "{sew}");
    assert!((cut - 10000.0).abs() < 1e-6, "{cut}");
    assert_eq!(
        report.pieces[0].cut_perimeter_mm.map(f64::round),
        Some(400.0)
    );
    assert!(report.pieces[0]
        .edges
        .iter()
        .all(|e| e.allowance_mm == Some(10.0)));
    assert_eq!(report.validation_findings, vec!["M1.RESTRICTION.SYNTHETIC"]);
}

#[test]
fn added_allowance_keeps_the_sewing_line_and_grows_the_cut() {
    let src = sq_with("  allowance a c 10mm added\n  allowance c a 0mm added\n");
    let (project, _) = run(&src, &inputs(&[("w", 100.0)], &[]), &Identity::default()).unwrap();
    let (sew, cut) = area_of(&project);
    assert!((sew - 10000.0).abs() < 1e-6);
    // Two edges grow by 10 mm: 110 x 110.
    assert!((cut - 12100.0).abs() < 1e-6, "{cut}");
}

#[test]
fn curved_outline_offsets_within_tolerance_and_validates() {
    let src = format!(
        "{HEAD}input w\npoint a = origin\npoint b = a right w\npoint c = b up w\npoint d = a up w\npoint m = midpoint a b\npoint n = m down 3cm\n\
piece panel \"Panel\" quantity 1 mirror none\n  curve a n b start down end up\n  line b c\n  line c d\n  line d a\n  allowance a a 1cm included\n  grain a d fixed\nend\n"
    );
    let (project, report) = run(&src, &inputs(&[("w", 100.0)], &[]), &Identity::default()).unwrap();
    assert!(
        report.allowance_offset_max_error_mm <= 0.01,
        "{}",
        report.allowance_offset_max_error_mm
    );
    assert_eq!(report.validation_findings, vec!["M1.RESTRICTION.SYNTHETIC"]);
    // Every sewing-line anchor is 10 mm inside the drafted outline (here: from the square sides or the curve).
    let tol = pattern_domain::ToleranceProfile::synthetic_dev();
    let p = &project.pieces[0];
    let cut = pattern_geometry::offset::cut_line(p, &tol)
        .unwrap()
        .unwrap();
    for a in &p.anchors {
        let q = pattern_geometry::V2::from(a.position);
        let n = cut.len();
        let d = (0..n)
            .map(|i| {
                let (u, v) = (cut[i], cut[(i + 1) % n]);
                let t = ((q - u).dot(v - u) / (v - u).dot(v - u)).clamp(0.0, 1.0);
                (u + (v - u) * t - q).norm()
            })
            .fold(f64::INFINITY, f64::min);
        assert!((d - 10.0).abs() < 0.05, "{:?} {d}", a.semantic_code);
    }
}

#[test]
fn allowances_must_cover_every_edge_once() {
    let i = inputs(&[("w", 100.0)], &[]);
    let e = err(&sq_with("  allowance a c 10mm included\n"), &i);
    assert!(e.to_string().contains("has no allowance"), "{e}");
    let e = err(
        &sq_with("  allowance a a 10mm included\n  allowance b c 1mm included\n"),
        &i,
    );
    assert!(e.to_string().contains("already has an allowance"), "{e}");
    let e = err(&sq_with("  allowance a a -1mm included\n"), &i);
    assert!(e.to_string().contains("negative"), "{e}");
    let e = err(&sq_with("  allowance a a 10mm\n"), &i);
    assert!(e.to_string().contains("'included'"), "{e}");
    let e = err(&sq_with("  allowance q a 10mm included\n"), &i);
    assert!(
        e.to_string().contains("does not start an outline edge"),
        "{e}"
    );
    let e = err(&sq_with("  allowance a a 1 included\n"), &i);
    assert!(e.to_string().contains("expected a length"), "{e}");
}

#[test]
fn allowance_change_across_a_smooth_join_is_refused() {
    let src = format!(
        "{HEAD}input w\npoint a = origin\npoint b = a right w\npoint c = b up w\npoint d = a up w\npoint m = midpoint a b\n\
piece panel \"Panel\" quantity 1 mirror none\n  line a m\n  line m b\n  line b c\n  line c d\n  line d a\n  allowance a m 10mm included\n  allowance m a 5mm included\n  grain a d fixed\nend\n"
    );
    let e = err(&src, &inputs(&[("w", 100.0)], &[]));
    assert!(e.to_string().contains("smooth join"), "{e}");
}

#[test]
fn marks_are_placed_by_distance_along_the_sewing_line() {
    let src = sq_with("  mark fwd a forward 25mm\n  mark bwd a back 130mm\n");
    let (project, _) = run(&src, &inputs(&[("w", 100.0)], &[]), &Identity::default()).unwrap();
    let p = &project.pieces[0];
    let at = |code: &str| {
        let f = p.features.iter().find(|f| f.semantic_code == code).unwrap();
        match f.anchor {
            pattern_domain::AnchorRef::SegmentParameter { segment_id, t } => {
                let c = pattern_geometry::Curve::from_segment(p, p.segment(segment_id).unwrap())
                    .unwrap();
                let q = c.eval(t).unwrap();
                (q.x, q.y)
            }
            pattern_domain::AnchorRef::Anchor { .. } => panic!("expected a segment parameter"),
        }
    };
    close(at("fwd"), (25.0, 0.0));
    // Back from a: along d->a (100 mm) then 30 mm more along c->d.
    close(at("bwd"), (30.0, 100.0));
    let i = inputs(&[("w", 100.0)], &[]);
    assert!(err(&sq_with("  mark x a forward 401mm\n"), &i)
        .to_string()
        .contains("further than"));
    assert!(err(&sq_with("  mark x q forward 1mm\n"), &i)
        .to_string()
        .contains("not an outline point"));
    assert!(err(&sq_with("  mark x a sideways 1mm\n"), &i)
        .to_string()
        .contains("forward"));
}

#[test]
fn allowances_wider_than_the_piece_are_refused() {
    let i = inputs(&[("w", 100.0)], &[]);
    let e = err(&sq_with("  allowance a a 50mm included\n"), &i);
    assert!(e.to_string().contains("wider than half"), "{e}");
    run(
        &sq_with("  allowance a a 40mm included\n"),
        &i,
        &Identity::default(),
    )
    .unwrap();
}

fn edit(point: &str, dx: f64, dy: f64) -> PointEdit {
    PointEdit {
        point: point.into(),
        dx_mm: dx,
        dy_mm: dy,
    }
}

/// SPIKE-006: a recorded edit moves the point as it is constructed, and every
/// later construction that uses it follows.
#[test]
fn point_edits_move_points_and_their_dependents() {
    let src = square("point m = midpoint b c\n");
    let mut inp = inputs(&[("w", 100.0)], &[]);
    inp.point_edits = vec![edit("b", 10.0, 0.0)];
    let p = points(&src, &inp);
    assert_eq!(p["b"], (110.0, 0.0));
    assert_eq!(p["c"], (110.0, 100.0)); // c = b up w follows b
    assert_eq!(p["m"], (110.0, 50.0));
    assert_eq!(p["a"], (0.0, 0.0));
    // The edited draft still builds a valid piece.
    run(&src, &inp, &Identity::default()).unwrap();
}

/// SPIKE-030: an editor override replaces a length constant and re-drafts.
#[test]
fn scalar_overrides_replace_a_length_constant() {
    let src = square("let off = 1cm\npoint e = a right off\n");
    let mut inp = inputs(&[("w", 100.0)], &[]);
    assert_eq!(points(&src, &inp)["e"], (10.0, 0.0)); // a.x + 1cm

    inp.scalar_overrides.insert("off".into(), 25.0);
    assert_eq!(points(&src, &inp)["e"], (25.0, 0.0)); // now 25 mm

    // An override that names no length constant is ignored (safe across drafts).
    inp.scalar_overrides = [("missing".to_string(), 5.0)].into_iter().collect();
    assert_eq!(points(&src, &inp)["e"], (10.0, 0.0));
}

#[test]
fn scalar_override_out_of_range_is_rejected() {
    let src = square("let off = 1cm\npoint e = a right off\n");
    let mut inp = inputs(&[("w", 100.0)], &[]);
    inp.scalar_overrides.insert("off".into(), -5.0);
    assert!(matches!(err(&src, &inp), DraftError::Input(m) if m.contains("off")));
}

#[test]
fn point_edits_are_checked() {
    let src = square("");
    let mut inp = inputs(&[("w", 100.0)], &[]);
    inp.point_edits = vec![edit("nope", 1.0, 0.0)];
    assert!(matches!(err(&src, &inp), DraftError::Input(m) if m.contains("nope")));
    inp.point_edits = vec![edit("b", 1.0, 0.0), edit("b", 2.0, 0.0)];
    assert!(matches!(err(&src, &inp), DraftError::Input(m) if m.contains("more than once")));
    inp.point_edits = vec![edit("b", f64::NAN, 0.0)];
    assert!(matches!(err(&src, &inp), DraftError::Input(_)));
    inp.point_edits = (0..=pattern_draft::MAX_POINT_EDITS)
        .map(|i| edit(&format!("p{i}"), 0.0, 0.0))
        .collect();
    assert!(matches!(err(&src, &inp), DraftError::Budget(_)));
    // An edit that folds the outline over itself is refused by the geometry gates.
    inp.point_edits = vec![edit("d", 150.0, -50.0)];
    assert!(run(&src, &inp, &Identity::default()).is_err());
}

#[test]
fn inputs_without_edits_parse_and_edits_round_trip() {
    let a = pattern_draft::parse_inputs(
        br#"{"schema_version":"pattern-draft-inputs/0.1","measurements_mm":{"w":100}}"#,
    )
    .unwrap();
    assert!(a.point_edits.is_empty());
    let b = pattern_draft::parse_inputs(
        br#"{"schema_version":"pattern-draft-inputs/0.1","measurements_mm":{"w":100},
            "point_edits":[{"point":"b","dx_mm":5,"dy_mm":-2}]}"#,
    )
    .unwrap();
    assert_eq!(b.point_edits, vec![edit("b", 5.0, -2.0)]);
    assert!(pattern_draft::parse_inputs(
        br#"{"schema_version":"pattern-draft-inputs/0.1","measurements_mm":{"w":100},
            "point_edits":[{"point":"b","dx_mm":5,"dy_mm":-2,"why":1}]}"#,
    )
    .is_err());
}
