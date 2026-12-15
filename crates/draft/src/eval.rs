//! Deterministic evaluation of a parsed draft.
//!
//! Only IEEE-754 correctly rounded `+ - * / sqrt` are used, so results are
//! bit-identical on every supported platform (same rule as `pattern_geometry`).
//! Every expression is dimension-checked: values are lengths (mm) or plain
//! numbers, and adding a length to a number is an error.

use crate::lang::{Axis, Construction, Draft, Expr, PieceDef, Stmt};
use crate::DraftError;
use pattern_domain::ToleranceProfile;
use pattern_geometry::V2;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const INPUTS_SCHEMA: &str = "pattern-draft-inputs/0.1";

/// Measurements and parameter choices for one evaluation. Values in mm.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftInputs {
    pub schema_version: String,
    pub measurements_mm: BTreeMap<String, f64>,
    #[serde(default)]
    pub params_mm: BTreeMap<String, f64>,
    /// Manual adjustments recorded in the editor (SPIKE-006). Each moves one
    /// named point by (dx, dy) **as it is constructed**, so every later
    /// construction that uses the point follows it — the same as a cutter
    /// changing one step of the draft. Applied in draft order; never defaults.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub point_edits: Vec<PointEdit>,
    /// Overrides of named length constants (`let` bindings), in mm. Lets the
    /// editor change a drafted constant — a seam allowance, a dart width, an
    /// ease — and re-draft, the same recorded-and-replayed way as a point move.
    /// An override of an unknown or non-length constant is ignored, so it is
    /// safe to send the same override to any draft.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub scalar_overrides: BTreeMap<String, f64>,
}

/// Largest number of recorded point edits per evaluation.
pub const MAX_POINT_EDITS: usize = 200;

/// One recorded manual adjustment: move `point` by (`dx_mm`, `dy_mm`)
/// (x to the right, y up — the draft's axes).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PointEdit {
    pub point: String,
    pub dx_mm: f64,
    pub dy_mm: f64,
}

fn edit_map(
    inputs: &DraftInputs,
    tol: &ToleranceProfile,
) -> Result<BTreeMap<String, V2>, DraftError> {
    if inputs.point_edits.len() > MAX_POINT_EDITS {
        return Err(DraftError::Budget(format!(
            "at most {MAX_POINT_EDITS} point edits are allowed"
        )));
    }
    let mut m = BTreeMap::new();
    for e in &inputs.point_edits {
        if !(e.dx_mm.is_finite()
            && e.dy_mm.is_finite()
            && e.dx_mm.abs() <= tol.max_abs_coordinate_mm
            && e.dy_mm.abs() <= tol.max_abs_coordinate_mm)
        {
            return Err(DraftError::Input(format!(
                "the edit of point '{}' must be finite and within the coordinate budget",
                e.point
            )));
        }
        if m.insert(e.point.clone(), V2::new(e.dx_mm, e.dy_mm))
            .is_some()
        {
            return Err(DraftError::Input(format!(
                "point '{}' is edited more than once (combine the moves)",
                e.point
            )));
        }
    }
    Ok(m)
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Val {
    v: f64,
    /// Power of length: 0 = number, 1 = length (mm), 2 = area.
    dim: i32,
}

#[derive(Debug, Clone)]
pub struct Evaluated {
    /// Points in definition order.
    pub points: Vec<(String, V2)>,
    pub pieces: Vec<PieceDef>,
    pub measures: Vec<(usize, String, String, String, String)>,
}

pub(crate) struct Env<'t> {
    scalars: BTreeMap<String, Val>,
    points: BTreeMap<String, V2>,
    tol: &'t ToleranceProfile,
}

impl Env<'_> {
    pub(crate) fn point(&self, line: usize, n: &str) -> Result<V2, DraftError> {
        self.points
            .get(n)
            .copied()
            .ok_or_else(|| DraftError::Reference {
                line,
                message: format!("point '{n}' is not defined above this line"),
            })
    }
}

fn eval_err(line: usize, m: impl Into<String>) -> DraftError {
    DraftError::Evaluation {
        line,
        message: m.into(),
    }
}

fn expr(env: &Env, line: usize, e: &Expr) -> Result<Val, DraftError> {
    let v = match e {
        Expr::Num { value, length } => Val {
            v: *value,
            dim: i32::from(*length),
        },
        Expr::Name(n) => *env.scalars.get(n).ok_or_else(|| DraftError::Reference {
            line,
            message: format!("value '{n}' is not defined above this line"),
        })?,
        Expr::Neg(a) => {
            let a = expr(env, line, a)?;
            Val {
                v: -a.v,
                dim: a.dim,
            }
        }
        Expr::Bin(op, a, b) => {
            let a = expr(env, line, a)?;
            let b = expr(env, line, b)?;
            match op {
                '+' | '-' => {
                    if a.dim != b.dim {
                        return Err(eval_err(
                            line,
                            format!(
                                "cannot {} a {} and a {} (add units, e.g. 4cm)",
                                if *op == '+' { "add" } else { "subtract" },
                                dim_name(a.dim),
                                dim_name(b.dim)
                            ),
                        ));
                    }
                    Val {
                        v: if *op == '+' { a.v + b.v } else { a.v - b.v },
                        dim: a.dim,
                    }
                }
                '*' => Val {
                    v: a.v * b.v,
                    dim: a.dim + b.dim,
                },
                _ => {
                    if b.v == 0.0 {
                        return Err(eval_err(line, "division by zero"));
                    }
                    Val {
                        v: a.v / b.v,
                        dim: a.dim - b.dim,
                    }
                }
            }
        }
        Expr::Dist(p, q) => Val {
            v: (env.point(line, q)? - env.point(line, p)?).norm(),
            dim: 1,
        },
        Expr::Min(a, b) | Expr::Max(a, b) => {
            let x = expr(env, line, a)?;
            let y = expr(env, line, b)?;
            if x.dim != y.dim {
                return Err(eval_err(line, "min/max arguments must have the same unit"));
            }
            let pick_x = if matches!(e, Expr::Min(..)) {
                x.v <= y.v
            } else {
                x.v >= y.v
            };
            if pick_x {
                x
            } else {
                y
            }
        }
    };
    if !v.v.is_finite() || v.dim.abs() > 4 {
        return Err(eval_err(line, "value is not finite"));
    }
    Ok(v)
}

fn dim_name(d: i32) -> &'static str {
    match d {
        0 => "number",
        1 => "length",
        2 => "area",
        _ => "quantity",
    }
}

fn length(env: &Env, line: usize, e: &Expr) -> Result<f64, DraftError> {
    let v = expr(env, line, e)?;
    if v.dim != 1 {
        return Err(eval_err(
            line,
            format!(
                "expected a length but this is a {} (add units, e.g. 4cm)",
                dim_name(v.dim)
            ),
        ));
    }
    Ok(v.v)
}

fn unit(tol: &ToleranceProfile, line: usize, d: V2, what: &str) -> Result<V2, DraftError> {
    let n = d.norm();
    if !n.is_finite() || tol.is_degenerate_length(n) {
        return Err(eval_err(line, format!("{what}: the two points coincide")));
    }
    Ok(d * (1.0 / n))
}

pub(crate) fn axis_vec(a: Axis) -> V2 {
    match a {
        Axis::Up => V2::new(0.0, 1.0),
        Axis::Down => V2::new(0.0, -1.0),
        Axis::Left => V2::new(-1.0, 0.0),
        Axis::Right => V2::new(1.0, 0.0),
    }
}

fn construct(env: &Env, line: usize, c: &Construction) -> Result<V2, DraftError> {
    let p = |n: &str| env.point(line, n);
    Ok(match c {
        Construction::Origin => V2::new(0.0, 0.0),
        Construction::Offset(a, ax, d) => p(a)? + axis_vec(*ax) * length(env, line, d)?,
        Construction::Along(a, b, d) => {
            let (pa, pb) = (p(a)?, p(b)?);
            pa + unit(env.tol, line, pb - pa, "along")? * length(env, line, d)?
        }
        Construction::Extend(a, b, d) => {
            let (pa, pb) = (p(a)?, p(b)?);
            pb + unit(env.tol, line, pb - pa, "extend")? * length(env, line, d)?
        }
        Construction::Midpoint(a, b) => {
            let (pa, pb) = (p(a)?, p(b)?);
            (pa + pb) * 0.5
        }
        Construction::Bisector(a, v, b, d) => {
            let pv = p(v)?;
            let ua = unit(env.tol, line, p(a)? - pv, "bisector")?;
            let ub = unit(env.tol, line, p(b)? - pv, "bisector")?;
            pv + unit(env.tol, line, ua + ub, "bisector (the arms are opposite)")?
                * length(env, line, d)?
        }
        Construction::Intersect(a, b, c2, d) => {
            let (pa, pb, pc, pd) = (p(a)?, p(b)?, p(c2)?, p(d)?);
            let r = pb - pa;
            let s = pd - pc;
            let den = r.cross(s);
            // |sin(angle)| between the lines must exceed the profile's angle epsilon.
            let ru = unit(env.tol, line, r, "intersect")?;
            let su = unit(env.tol, line, s, "intersect")?;
            if ru.cross(su).abs() <= env.tol.angle_epsilon_rad {
                return Err(eval_err(line, "intersect: the lines are parallel"));
            }
            let t = (pc - pa).cross(s) / den;
            pa + r * t
        }
        Construction::Normal(a, b, q, d) => {
            let u = unit(env.tol, line, p(b)? - p(a)?, "normal")?;
            p(q)? + u.perp() * length(env, line, d)?
        }
        Construction::Xy(a, b) => V2::new(p(a)?.x, p(b)?.y),
        Construction::CircleLine(cn, r, a, b) => {
            // Point on line A→B at distance r from C; the solution farthest along A→B.
            let (pc, pa, pb) = (p(cn)?, p(a)?, p(b)?);
            let rad = length(env, line, r)?;
            if rad <= 0.0 {
                return Err(eval_err(line, "circle_line: radius must be positive"));
            }
            let u = unit(env.tol, line, pb - pa, "circle_line")?;
            let w = pa - pc;
            let bq = w.dot(u);
            let disc = bq * bq - (w.dot(w) - rad * rad);
            if disc < 0.0 {
                return Err(eval_err(
                    line,
                    "circle_line: the line does not reach that distance",
                ));
            }
            pa + u * (-bq + disc.sqrt())
        }
    })
}

fn range_ok(
    env: &Env,
    line: usize,
    (lo, hi): &(Expr, Expr),
    v: f64,
    what: &str,
) -> Result<(), DraftError> {
    let lo = length(env, line, lo)?;
    let hi = length(env, line, hi)?;
    if lo > hi {
        return Err(eval_err(line, format!("{what}: range is empty")));
    }
    if v < lo || v > hi {
        return Err(DraftError::Input(format!(
            "{what} is outside the range declared by the draft (line {line})"
        )));
    }
    Ok(())
}

pub fn evaluate(
    d: &Draft,
    inputs: &DraftInputs,
    tol: &ToleranceProfile,
) -> Result<Evaluated, DraftError> {
    if inputs.schema_version != INPUTS_SCHEMA {
        return Err(DraftError::Input(format!(
            "schema_version must be '{INPUTS_SCHEMA}'"
        )));
    }
    let edits = edit_map(inputs, tol)?;
    let mut applied = 0usize;
    let mut env = Env {
        scalars: BTreeMap::new(),
        points: BTreeMap::new(),
        tol,
    };
    let mut order = Vec::new();
    let mut pieces = Vec::new();
    let mut measures = Vec::new();
    let mut declared_inputs = Vec::new();
    let mut declared_params = Vec::new();
    let taken = |line: usize, n: &str, env: &Env| -> Result<(), DraftError> {
        if env.scalars.contains_key(n) || env.points.contains_key(n) {
            return Err(DraftError::Reference {
                line,
                message: format!("'{n}' is already defined"),
            });
        }
        Ok(())
    };
    for (line, s) in &d.stmts {
        let line = *line;
        match s {
            Stmt::Input { name, range } => {
                taken(line, name, &env)?;
                let v = *inputs.measurements_mm.get(name).ok_or_else(|| {
                    DraftError::Input(format!("measurement '{name}' is required"))
                })?;
                if !(v.is_finite() && v > 0.0) {
                    return Err(DraftError::Input(format!(
                        "measurement '{name}' must be a positive number of mm"
                    )));
                }
                if let Some(r) = range {
                    range_ok(&env, line, r, v, &format!("measurement '{name}'"))?;
                }
                declared_inputs.push(name.clone());
                env.scalars.insert(name.clone(), Val { v, dim: 1 });
            }
            Stmt::Param { name, range } => {
                taken(line, name, &env)?;
                let v = *inputs.params_mm.get(name).ok_or_else(|| {
                    DraftError::Input(format!(
                        "parameter '{name}' must be chosen explicitly (no default is assumed)"
                    ))
                })?;
                if !v.is_finite() {
                    return Err(DraftError::Input(format!(
                        "parameter '{name}' must be finite"
                    )));
                }
                range_ok(&env, line, range, v, &format!("parameter '{name}'"))?;
                declared_params.push(name.clone());
                env.scalars.insert(name.clone(), Val { v, dim: 1 });
            }
            Stmt::Let(name, e) => {
                taken(line, name, &env)?;
                let mut v = expr(&env, line, e)?;
                // Editor override: replace a length constant's value with the
                // given mm. Only length constants can be overridden; others keep
                // their drafted value so an override meant for another draft is a no-op.
                if let Some(ov) = inputs.scalar_overrides.get(name) {
                    if v.dim == 1 {
                        if !(ov.is_finite() && *ov >= 0.0 && *ov <= tol.max_abs_coordinate_mm) {
                            return Err(DraftError::Input(format!(
                                "the override of '{name}' must be a non-negative length within the budget"
                            )));
                        }
                        v = Val { v: *ov, dim: 1 };
                    }
                }
                env.scalars.insert(name.clone(), v);
            }
            Stmt::Point(name, c) => {
                taken(line, name, &env)?;
                let mut p = construct(&env, line, c)?;
                if let Some(d) = edits.get(name) {
                    p = p + *d;
                    applied += 1;
                }
                if !(p.is_finite()
                    && p.x.abs() <= tol.max_abs_coordinate_mm
                    && p.y.abs() <= tol.max_abs_coordinate_mm)
                {
                    return Err(eval_err(
                        line,
                        format!("point '{name}' exceeds the coordinate budget"),
                    ));
                }
                env.points.insert(name.clone(), p);
                order.push((name.clone(), p));
            }
            Stmt::Piece(p) => {
                if pieces.iter().any(|q: &PieceDef| q.code == p.code) {
                    return Err(DraftError::Reference {
                        line,
                        message: format!("piece '{}' is defined twice", p.code),
                    });
                }
                let mut p = p.clone();
                for a in &mut p.allowances {
                    let w = length(&env, a.line, &a.width)?;
                    if w < 0.0 {
                        return Err(eval_err(a.line, "seam allowance must not be negative"));
                    }
                    a.width_mm = Some(w);
                }
                for d in &mut p.darts {
                    if let Some(w) = &d.width {
                        let v = length(&env, d.line, w)?;
                        if v <= 0.0 {
                            return Err(eval_err(d.line, "dart width must be positive"));
                        }
                        d.width_mm = Some(v);
                    }
                }
                for m in &mut p.marks {
                    let d = length(&env, m.line, &m.distance)?;
                    if d < 0.0 {
                        return Err(eval_err(
                            m.line,
                            "mark distance must not be negative (use forward/back)",
                        ));
                    }
                    m.distance_mm = Some(d);
                }
                pieces.push(p);
            }
            Stmt::Measure {
                code,
                piece,
                from,
                to,
            } => {
                measures.push((line, code.clone(), piece.clone(), from.clone(), to.clone()));
            }
        }
    }
    for k in inputs.measurements_mm.keys() {
        if !declared_inputs.contains(k) {
            return Err(DraftError::Input(format!(
                "measurement '{k}' is not used by this draft"
            )));
        }
    }
    for k in inputs.params_mm.keys() {
        if !declared_params.contains(k) {
            return Err(DraftError::Input(format!(
                "parameter '{k}' is not declared by this draft"
            )));
        }
    }
    if applied != edits.len() {
        let unknown: Vec<&String> = edits
            .keys()
            .filter(|k| !order.iter().any(|(n, _)| n == *k))
            .collect();
        return Err(DraftError::Input(format!(
            "point edits name points this draft does not define: {unknown:?}"
        )));
    }
    if pieces.is_empty() {
        return Err(DraftError::Reference {
            line: 1,
            message: "a draft must define at least one piece".into(),
        });
    }
    Ok(Evaluated {
        points: order,
        pieces,
        measures,
    })
}

pub(crate) fn env_from<'t>(points: &[(String, V2)], tol: &'t ToleranceProfile) -> Env<'t> {
    Env {
        scalars: BTreeMap::new(),
        points: points.iter().cloned().collect(),
        tol,
    }
}

/// Declared interface of a draft (no evaluation of geometry).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DraftDescription {
    pub schema_version: &'static str,
    pub draft: String,
    pub draft_version: u32,
    pub garment: String,
    pub status: String,
    pub sources: Vec<String>,
    pub measurements: Vec<DeclaredValue>,
    pub parameters: Vec<DeclaredValue>,
    pub pieces: Vec<String>,
    /// Named points in draft order (what editor edits may refer to).
    pub points: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DeclaredValue {
    pub code: String,
    /// `[min, max]` in mm when the declared range uses constants only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub range_mm: Option<[f64; 2]>,
}

pub const DESCRIPTION_SCHEMA: &str = "pattern-draft-description/0.1";

/// Describe a parsed draft: its measurement inputs, parameters (with ranges)
/// and pieces — the contract callers must satisfy.
pub fn describe(d: &Draft, tol: &ToleranceProfile) -> DraftDescription {
    let env = Env {
        scalars: BTreeMap::new(),
        points: BTreeMap::new(),
        tol,
    };
    let range = |r: &(Expr, Expr)| -> Option<[f64; 2]> {
        Some([length(&env, 0, &r.0).ok()?, length(&env, 0, &r.1).ok()?])
    };
    let mut measurements = Vec::new();
    let mut parameters = Vec::new();
    let mut pieces = Vec::new();
    let mut points = Vec::new();
    for (_, s) in &d.stmts {
        match s {
            Stmt::Point(name, _) => points.push(name.clone()),
            Stmt::Input { name, range: r } => measurements.push(DeclaredValue {
                code: name.clone(),
                range_mm: r.as_ref().and_then(range),
            }),
            Stmt::Param { name, range: r } => parameters.push(DeclaredValue {
                code: name.clone(),
                range_mm: range(r),
            }),
            Stmt::Piece(p) => pieces.push(p.code.clone()),
            _ => {}
        }
    }
    DraftDescription {
        schema_version: DESCRIPTION_SCHEMA,
        draft: d.name.clone(),
        draft_version: d.version,
        garment: d.garment.clone(),
        status: d.status.clone(),
        sources: d.sources.clone(),
        measurements,
        parameters,
        pieces,
        points,
    }
}
