//! Transient display projection of a project for the canvas.

use crate::camera::PX_PER_MM_AT_100;
use pattern_domain::{
    AnchorKind, AnchorRef, FeatureKind, PatternPiece, PatternProject, SegmentRole, ToleranceProfile,
};
use pattern_geometry::{BoundingBox, Curve, V2};
use serde::Serialize;

pub const DISPLAY_SCHEMA: &str = "display-list/0.1";
/// Maximum chord deviation of a displayed curve, in screen pixels.
pub const DISPLAY_DEVIATION_PX: f64 = 0.25;

pub type Pt = [f64; 2];

fn pt(v: V2) -> Pt {
    [v.x, v.y]
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DisplaySegment {
    pub segment_id: String,
    pub role: SegmentRole,
    pub on_perimeter: bool,
    /// Model-space polyline (mm) including both endpoints.
    pub points: Vec<Pt>,
    /// Seam-allowance width (mm) on this sew-perimeter segment, when the piece
    /// carries allowances (ADR-0003). `None` means no allowance is defined here.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seam_allowance_mm: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DisplayAnchor {
    pub anchor_id: String,
    pub kind: AnchorKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub semantic_code: Option<String>,
    pub at: Pt,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DisplayFeature {
    pub feature_id: String,
    pub kind: FeatureKind,
    pub semantic_code: String,
    pub at: Pt,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DisplayPiece {
    pub piece_id: String,
    pub piece_code: String,
    pub name: String,
    /// `[min_x, min_y, max_x, max_y]` in mm.
    pub bounds: [f64; 4],
    pub segments: Vec<DisplaySegment>,
    pub anchors: Vec<DisplayAnchor>,
    pub features: Vec<DisplayFeature>,
    pub grain: [Pt; 2],
    /// Derived cutting line (closed), when the piece carries seam allowances (ADR-0003).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cut_line: Option<Vec<Pt>>,
    /// IDs that could not be projected (dangling references); shown, never hidden.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub unresolved: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DisplayList {
    pub schema_version: &'static str,
    pub project_id: String,
    pub revision_id: String,
    pub synthetic: bool,
    pub flatten_deviation_mm: f64,
    /// Zoom range for which this list stays within ~2 × the pixel deviation.
    pub valid_zoom_range: [f64; 2],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bounds: Option<[f64; 4]>,
    pub pieces: Vec<DisplayPiece>,
}

fn bb_arr(b: &BoundingBox) -> [f64; 4] {
    [b.min.x, b.min.y, b.max.x, b.max.y]
}

/// Position of an [`AnchorRef`] in model space.
pub fn resolve_ref(piece: &PatternPiece, r: &AnchorRef) -> Option<V2> {
    match r {
        AnchorRef::Anchor { anchor_id } => piece.anchor(*anchor_id).map(|a| V2::from(a.position)),
        AnchorRef::SegmentParameter { segment_id, t } => {
            let seg = piece
                .segments
                .iter()
                .find(|s| s.segment_id == *segment_id)?;
            Curve::from_segment(piece, seg).ok()?.eval(*t).ok()
        }
    }
}

fn project_piece(piece: &PatternPiece, tol: &ToleranceProfile) -> DisplayPiece {
    let mut bb: Option<BoundingBox> = None;
    let mut include = |p: V2| match &mut bb {
        Some(b) => b.include(p),
        None => bb = Some(BoundingBox::from_point(p)),
    };
    let mut unresolved = Vec::new();
    let mut segments = Vec::new();
    for seg in &piece.segments {
        match Curve::from_segment(piece, seg) {
            Ok(c) => {
                let pts = c.flatten(tol);
                pts.iter().for_each(|p| include(*p));
                segments.push(DisplaySegment {
                    segment_id: seg.segment_id.to_string(),
                    role: seg.role,
                    on_perimeter: piece.sew_perimeter.segment_ids.contains(&seg.segment_id),
                    points: pts.into_iter().map(pt).collect(),
                    seam_allowance_mm: piece.seam_allowance(seg.segment_id),
                });
            }
            Err(_) => unresolved.push(seg.segment_id.to_string()),
        }
    }
    let anchors = piece
        .anchors
        .iter()
        .map(|a| {
            let p = V2::from(a.position);
            include(p);
            DisplayAnchor {
                anchor_id: a.anchor_id.to_string(),
                kind: a.kind,
                semantic_code: a.semantic_code.clone(),
                at: pt(p),
            }
        })
        .collect();
    let mut features = Vec::new();
    for f in &piece.features {
        match resolve_ref(piece, &f.anchor) {
            Some(p) => features.push(DisplayFeature {
                feature_id: f.feature_id.to_string(),
                kind: f.kind,
                semantic_code: f.semantic_code.clone(),
                at: pt(p),
            }),
            None => unresolved.push(f.feature_id.to_string()),
        }
    }
    let grain = [
        pt(V2::from(piece.grain.start)),
        pt(V2::from(piece.grain.end)),
    ];
    include(V2::from(piece.grain.start));
    include(V2::from(piece.grain.end));
    let cut_line = match pattern_geometry::offset::cut_line(piece, tol) {
        Ok(Some(c)) => {
            c.iter().for_each(|p| include(*p));
            Some(c.into_iter().map(pt).collect())
        }
        Ok(None) => None,
        Err(_) => {
            unresolved.push(format!("cut_line:{}", piece.sew_perimeter.loop_id));
            None
        }
    };
    let bounds = bb.map_or([0.0; 4], |b| bb_arr(&b));
    DisplayPiece {
        piece_id: piece.piece_id.to_string(),
        piece_code: piece.piece_code.clone(),
        name: piece.name.clone(),
        bounds,
        segments,
        anchors,
        features,
        grain,
        cut_line,
        unresolved,
    }
}

/// Chord deviation (mm) giving at most [`DISPLAY_DEVIATION_PX`] at `zoom`,
/// never finer than the profile's own flattening deviation.
pub fn display_deviation_mm(tol: &ToleranceProfile, zoom: f64) -> f64 {
    let z = zoom.clamp(crate::camera::MIN_ZOOM, crate::camera::MAX_ZOOM);
    (DISPLAY_DEVIATION_PX / (z * PX_PER_MM_AT_100)).max(tol.flattening_deviation_mm)
}

/// Project every piece for display at `zoom`.
pub fn display_list(project: &PatternProject, tol: &ToleranceProfile, zoom: f64) -> DisplayList {
    let dev = display_deviation_mm(tol, zoom);
    let display_tol = ToleranceProfile {
        flattening_deviation_mm: dev,
        ..tol.clone()
    };
    let pieces: Vec<DisplayPiece> = project
        .pieces
        .iter()
        .map(|p| project_piece(p, &display_tol))
        .collect();
    let bounds = pieces.iter().fold(None::<[f64; 4]>, |acc, p| {
        Some(match acc {
            None => p.bounds,
            Some(a) => [
                a[0].min(p.bounds[0]),
                a[1].min(p.bounds[1]),
                a[2].max(p.bounds[2]),
                a[3].max(p.bounds[3]),
            ],
        })
    });
    DisplayList {
        schema_version: DISPLAY_SCHEMA,
        project_id: project.project_id.to_string(),
        revision_id: project.revision_id.to_string(),
        synthetic: project.is_synthetic(),
        flatten_deviation_mm: dev,
        valid_zoom_range: [zoom / 2.0, zoom * 2.0],
        bounds,
        pieces,
    }
}

/// Project a single piece at `zoom` (used for disposable edit previews).
pub fn display_piece(piece: &PatternPiece, tol: &ToleranceProfile, zoom: f64) -> DisplayPiece {
    let display_tol = ToleranceProfile {
        flattening_deviation_mm: display_deviation_mm(tol, zoom),
        ..tol.clone()
    };
    project_piece(piece, &display_tol)
}

/// Bounding box of one piece (for `view.fit_piece`).
pub fn piece_bounds(list: &DisplayList, piece_id: &str) -> Option<BoundingBox> {
    list.pieces
        .iter()
        .find(|p| p.piece_id == piece_id)
        .map(|p| BoundingBox {
            min: V2::new(p.bounds[0], p.bounds[1]),
            max: V2::new(p.bounds[2], p.bounds[3]),
        })
}
