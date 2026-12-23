/**
 * Marker / lay planning (SPIKE-031).
 *
 * A marker is the arrangement of a garment's pattern pieces on a length of fabric
 * of a fixed width. It tells the cutter how much fabric a garment needs and how
 * efficiently the cloth is used. This computes a first-pass marker by packing the
 * pieces' bounding boxes along the fabric, keeping each piece on its grain (no
 * free rotation — grain matters), which is a conservative, honest estimate rather
 * than a tight nest of the irregular shapes.
 *
 * It is pure geometry on the display list's perimeter points (mm); nothing is
 * changed. Efficiency is the pieces' real outline area over the marker rectangle.
 */
import type { Pt } from "./camera.ts";

export interface PieceShape {
  id: string;
  label: string;
  points: readonly Pt[]; // perimeter points, mm, in the piece's own axes
}

export interface Placement {
  id: string;
  label: string;
  offsetX: number; // add to each of the piece's points to place it in the marker
  offsetY: number;
  x: number; // bounding-box origin in the marker
  y: number;
  w: number;
  h: number;
  fits: boolean; // false when the piece is wider than the fabric
}

export interface Marker {
  placements: Placement[];
  lengthMm: number; // marker length (down the fabric)
  widthMm: number; // the fabric width used
  usedAreaMm2: number; // sum of the piece outline areas
  markerAreaMm2: number; // length × width
  efficiency: number; // usedArea / markerArea, 0..1
  anyUnplaceable: boolean;
}

export function bounds(points: readonly Pt[]): { minX: number; minY: number; w: number; h: number } {
  if (points.length === 0) return { minX: 0, minY: 0, w: 0, h: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, w: maxX - minX, h: maxY - minY };
}

/** Absolute polygon area (shoelace); the points are treated as a closed loop. */
export function polygonAreaMm2(points: readonly Pt[]): number {
  if (points.length < 3) return 0;
  let twice = 0;
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i]!;
    const [x2, y2] = points[(i + 1) % points.length]!;
    twice += x1 * y2 - x2 * y1;
  }
  return Math.abs(twice) / 2;
}

/**
 * Pack pieces onto a fabric of `fabricWidthMm` using shelves (rows): pieces are
 * placed left to right until the next would overflow the width, then a new row
 * starts below. Taller pieces first, for a tidier lay. `gapMm` leaves space
 * between pieces. A piece wider than the fabric is flagged and laid on its own row.
 */
export function packMarker(pieces: readonly PieceShape[], fabricWidthMm: number, gapMm = 10): Marker {
  if (!(fabricWidthMm > 0)) throw new Error("fabric width must be positive");
  const items = pieces
    .map((p) => ({ p, b: bounds(p.points), area: polygonAreaMm2(p.points) }))
    .filter((it) => it.b.w > 0 && it.b.h > 0)
    .sort((a, b) => b.b.h - a.b.h || a.p.id.localeCompare(b.p.id));

  const placements: Placement[] = [];
  let usedAreaMm2 = 0;
  let anyUnplaceable = false;
  let cursorX = 0;
  let rowY = 0;
  let rowH = 0;
  for (const { p, b, area } of items) {
    const fits = b.w <= fabricWidthMm;
    if (!fits) anyUnplaceable = true;
    // Start a new row if this piece would overflow the width (or never fits).
    if (cursorX > 0 && (cursorX + b.w > fabricWidthMm || !fits)) {
      rowY += rowH + gapMm;
      cursorX = 0;
      rowH = 0;
    }
    const x = cursorX;
    const y = rowY;
    placements.push({
      id: p.id,
      label: p.label,
      x,
      y,
      w: b.w,
      h: b.h,
      fits,
      offsetX: x - b.minX,
      offsetY: y - b.minY,
    });
    usedAreaMm2 += area;
    cursorX = fits ? x + b.w + gapMm : 0; // an oversized piece takes its own row
    rowH = Math.max(rowH, b.h);
  }
  const lengthMm = rowY + rowH;
  const markerAreaMm2 = lengthMm * fabricWidthMm;
  return {
    placements,
    lengthMm,
    widthMm: fabricWidthMm,
    usedAreaMm2,
    markerAreaMm2,
    efficiency: markerAreaMm2 > 0 ? usedAreaMm2 / markerAreaMm2 : 0,
    anyUnplaceable,
  };
}
