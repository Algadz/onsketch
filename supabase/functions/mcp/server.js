// OnSketch MCP server: the protocol and the tools, with no I/O of its own.
//
// index.ts (the Edge Function) checks the caller's OAuth token, builds a
// `store` that reads and writes the caller's projects (row-level security
// applies: it holds the caller's token, never the service key), and hands
// each JSON-RPC message to handleMessage(). Tests pass a fake store.
//
// Streamable HTTP, stateless: every POST carries one message and gets one
// JSON answer (no SSE stream, no session id). Enough for tools.
//
// The modules under ./_app/ are copies of app/src/ made by
// scripts/build-mcp.mjs (the Edge Function can only ship files in its own
// folder). Edit app/src/, never ./_app/.
import { buildFromSpec, SpecError, cleanTitle, readSpec, attachSpec, sketchState, SHAPE_TYPES, CONSTRAINT_TYPES } from './_app/core/spec.js';
import { moveVariables, restoreSketch, snapshotSketch, sweepVariable } from './_app/core/sweep.js';
import { sketchSVG, sketchThumbnailSVG } from './_app/render/sketch-svg.js';
import { DRAWING_TYPES, LINE_STYLE_IDS } from './_app/core/spec-drawing.js';
import { SHAPE_IDS, SHAPE_FILLS } from './_app/core/shapes.js';
import { ARROW_HEADS, ARROW_TIPS } from './_app/core/arrows.js';
import { Project } from './_app/core/model.js';
import { IMAGE_MAX_BYTES, IMAGE_TYPES } from './_app/core/images.js';
import { toDXF } from './_app/core/dxf.js';

export const SERVER_INFO = {
  name: 'onsketch', title: 'OnSketch', version: '1.0.0', websiteUrl: 'https://onsketch.io',
  // MCP 2025-11-25 server icons (clients that support them show these instead of the host's favicon)
  icons: [
    { src: 'https://onsketch.io/favicon.svg', mimeType: 'image/svg+xml', sizes: ['any'] },
    { src: 'https://onsketch.io/apple-touch-icon.png', mimeType: 'image/png', sizes: ['180x180'] },
  ],
};
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

export const FORMAT = `OnSketch sketch format (the "spec").
Coordinates are numbers in the sketch's units (default mm), x to the right, y UP (math axes, not screen axes). Angles in degrees.

An OnSketch sketch has two sides, and a good sketch uses both, tied together:
- CAD ("shapes" + "constraints"): a SIMPLE skeleton, only what has a real size or moves: the main outlines whose dimensions matter, holes, pivots, links and bars, rails, the frame of a mechanism. Thin black lines with dimensions the user can edit; parametric where it helps (variables, formulas, sliders). Typically 5 to 30 shapes: few, clean, well constrained.
- Paint ("drawing", "fills", "layers", "background"): everything that makes it look good: colour fills, marker shading and highlights, pen details, ready-made shapes, labels, callouts, arrows, motion paths, a title, pictures. Attach it to the CAD ("link", arrow ends on shapes, fills inside outlines) so it follows when a dimension changes or the mechanism moves.
Decide for each element: does it have a size the user will edit, or does it move? CAD. Is it there to be seen (colour, texture, shading, decoration, people, context, lettering, arrows)? Paint. Never model decoration in CAD (no bolt heads, wood grain, shading, hatching, lettering or arrowheads built from lines), and never put real geometry in the paint.

{
  "units": "mm",                                  // optional: mm, cm, m, km, in, ft, mi
  "variables": { "W": 80, "H": "W / 2" },         // optional: named values and formulas (see Parametric)
  "points": { "A": [0, 0], "B": [40, 0] },        // optional named points
  "shapes": [ ... ],                              // required: CAD geometry (and mirror / pattern operations)
  "constraints": [ ... ],                         // optional: relations and dimensions the solver keeps true
  "layers": ["Part", "Notes"],                    // optional: layer names, bottom to top (or { "name", "visible", "opacity" })
  "fills": [ ... ],                               // optional: colour inside closed CAD outlines
  "drawing": [ ... ],                             // optional: text, arrows, ink, shapes, pictures, traced paths; drawn in this order
  "background": "#f7f3ea",                        // optional: canvas colour
  "line_weight": 1.4,                             // optional: CAD line width in screen px for the whole sketch (default 1.4: leave it)
  "display": { "dimensions": false }              // optional: what the editor shows when the sketch is opened (see Display)
}

Points. Wherever a point is expected (P) you can give a name ("A"), a point of a shape ("plate.tl", "hole.center", "l1.end") or plain coordinates [x, y]. Plain coordinates join any point already at that place, so a closed outline is just shapes that meet. Each named point is its own point (two names at one place are two points).
Ids. Give shapes, constraints and drawing items an "id" (letters, digits, _ - and .): get_sketch returns them as given and edit_sketch changes items by id.

Shapes (each may have "id": a name like "plate" or "hole_1", "construction": true for guide geometry, "layer", "line_style" (${LINE_STYLE_IDS.join(', ')}). CAD lines are always black, one thin weight for the whole sketch (leave it at the default 1.4 px: a CAD drawing reads best with thin lines; "line_weight": 2 at the top level only for a bolder look, never above 2.5; a shape's "weight" also sets it for the whole sketch) (their colour shows constraint state in the editor): colour comes from fills and the drawing side):
- line:      { "type": "line", "from": P, "to": P }                                 points: id.start, id.end
- polyline:  { "type": "polyline", "points": [P, P, ...], "closed": true }           segments: id.s1, id.s2… (s1 runs from point 1 to 2); points: id.p1, id.p2…
- rectangle: { "type": "rectangle", "corner": [x, y], "width": w, "height": h }      bottom-left corner; sides id.bottom, id.right, id.top, id.left; corners id.bl, id.br, id.tr, id.tl; comes with horizontal / vertical sides
- circle:    { "type": "circle", "center": P, "r": 5 }   (or "d": 10)                point: id.center
- arc:       { "type": "arc", "center": P, "from": P, "to": P }   counter-clockwise from "from" to "to" (add "clockwise": true for the other way); both ends must be at the same distance from the centre.
             or { "type": "arc", "center": P, "r": 5, "start_angle": 0, "end_angle": 90 }     points: id.center, id.start, id.end
- ellipse:   { "type": "ellipse", "center": P, "rx": 30, "ry": 20, "angle": 0 }   rx along its own x axis, ry along its y axis, "angle": the direction of its x axis (degrees). Points: id.center, id.f1, id.f2 (its foci: using one makes a point held on that focus, e.g. a sun at "orbit.f1"; f1 is on the + side of the longer axis).
- ellipse_arc: { "type": "ellipse_arc", "center": P, "rx", "ry", "angle", "from": P, "to": P }   counter-clockwise from "from" to "to", both on the ellipse (else the error gives the point to use);
             or "start_angle" / "end_angle" (directions from the centre, degrees) instead of from / to.   Points: id.center, id.start, id.end, id.f1, id.f2. Its ends join other shapes like a line's.
- formula:   { "type": "formula", "origin": P, "x": "R*cos(t)", "y": "R*0.6*sin(t)", "t": [0, 360], "samples": 240 }   a curve from formulas of t (trigonometry in degrees: [0, 360] is a full turn), placed with (0, 0) at "origin". The formulas may use variables and dimension names: the curve follows them. For orbits ("a*cos(t) - c", "b*sin(t)": focus at the origin), spirals ("k*t*cos(t)"), epicycles ("R*cos(t) + r*cos(12*t)"), involutes, Lissajous figures, waves. Point: id.origin. A closed one (ends meeting) can be filled. Not editable by dragging: change its formulas or variables.
- curve:     { "type": "curve", "points": [P, P, P, ...], "closed": true }   a smooth curve through the points (Bézier segments id.s1, id.s2…, smooth where they meet; "smooth": false for corners); points id.p1…
             or one Bézier: { "type": "curve", "from": P, "to": P, "c1": [x, y], "c2": [x, y] }   (c1 / c2: handles; "curve.c1" / "curve.c2" name them in "symmetric" and "fix")
- polygon:   { "type": "polygon", "center": P, "sides": 6, "r": 10 (centre to corner) or "side": 10, "angle": 90 (first corner's direction) }   regular, as the Polygon tool makes it: sides id.s1…, corners id.p1…, construction circle id.circle (dimension its radius to size it)
- bar:       { "type": "bar", "from": P, "to": P, "width": 8, "hole": 3 (optional pivot holes) }   a link / slot with round ends between two pivots: shapes id.axis (pivot to pivot, construction: dimension its length, measure its angle), id.side1, id.side2, id.cap1, id.cap2, id.hole1, id.hole2; points id.start, id.end. Only the pivots are free: perfect for mechanisms ("width" may be a formula).
- point:     { "type": "point", "at": P }                                            the id names the point
Operations (they make shapes, kept in step with the originals):
- mirror:    { "type": "mirror", "id": "m", "of": [shape or group ids], "axis": line }   copies mirrored about the line, tied by symmetry (change the original, the copy follows); copies are "m.<original id>" (e.g. "m.wall", "m.wall.start"). Points on the axis are shared, so a half outline mirrored is a closed outline.
- pattern:   { "type": "pattern", "kind": "linear", "of": [ids], "count": 4, "spacing": 10, "angle": 0 (or "along": line), "count2": 2, "spacing2": 8, "angle2": 90 (or "along2") }   rows and columns of copies (count includes the original)
             { "type": "pattern", "kind": "circular", "of": [ids], "center": P, "count": 6, "total_angle": 360 }   copies round a point (360: evenly all round; less: spread over that angle)
             { "type": "pattern", "kind": "points", "of": [ids], "origin": P, "targets": [P, ...] }   a copy at each target (the origin lands on it)
             Copies follow the originals and can't be named: dimension the originals. Counts, spacings and angles may be formulas ("W / 5").
A group id (rectangle, polyline, curve path, polygon, bar, mirror) stands for all its shapes in "of", and for the whole part in a drawing item's "link".

Constraints (a, b are shape ids unless said; P is a point):
- horizontal / vertical:        { "line": id }  or  { "a": P, "b": P } (two points level / aligned)
- parallel, perpendicular, collinear: { "a": line, "b": line }
- equal:        { "a", "b" }  two lines (same length), two circles / arcs (same radius) or two ellipses / elliptical arcs (same radii and axis)
- concentric:   { "a", "b" }  circles / arcs / ellipses
- tangent:      { "a", "b" }  line + circle/arc/ellipse, two circles/arcs or a circle and an ellipse ("internal": true for one inside the other), or a curve's end + a line / circle / arc / ellipse ("at": "start" | "end", else the end that touches it)
- focus:        { "point": P, "shape": ellipse, "which": 1 | 2 }   the point is a focus of the ellipse (same as using "e.f1" / "e.f2")
- smooth:       { "point": P }  two curves meeting at P without a kink
- coincident:   { "a": P, "b": P }   (usually unneeded: reuse the point instead)
- midpoint:     { "point": P, "line": id }
- on:           { "point": P, "shape": line, circle/arc, ellipse, curve or formula curve }   on a formula curve, "t": 90 (or a formula / variable: "T") puts the point where the formulas are at that t: drive "T" with a slider and the point travels the curve (a planet on its orbit).
- symmetric:    { "a": P, "b": P, "axis": line }
- fix:          { "point": P }   holds the point where it is;  { "shape": circle/arc, "param": "r" | "start_angle" | "end_angle" } holds that value (an ellipse: "rx" | "ry" | "angle")
- offset:       { "a": source, "b": its copy, "value": 3 }  or  { "pairs": [[source, copy], ...], "value": 3 }   copies kept parallel (lines) / concentric (circles, arcs) at one distance. Draw the copies yourself at that distance, on the side you want (each copy keeps its side; "value" is the positive distance; a copy may run either way). An offset already makes its lines parallel: don't offset a rectangle's sides to another rectangle (its sides are already horizontal / vertical: over-defined); draw the copy as a polyline, or use "distance".
Dimensions ("value": a number, or a formula; "name": a name for formulas to use; "reference": true makes it measure only: shown, not enforced, "value" may be left out):
- distance:     { "a": P, "b": P, "value": 12, "axis": "x" | "y" (optional: horizontal / vertical distance) }   point to line: { "a": P, "b": line, "value": 12 }   two circles/arcs: { "a", "b", "value", "mode": "gap" (between them, default) | "radial" (radius of a minus radius of b) }
- length:       { "line": id, "value": 40 }
- radius / diameter: { "shape": circle or arc, "value": 5 }   an ellipse: { "shape": ellipse, "axis": "x" | "y", "value": 30 } (rx or ry)
- angle:        { "shape": ellipse, "value": 20 }   the direction of an ellipse's x axis, from +x (degrees)
                { "a": line, "b": line, "value": 30 }   degrees between the lines as drawn (0–180). "a" / "b" may also be two points [P, P] (the direction from the first to the second). "signed": true: the angle counter-clockwise from a to b (-180–180).

Parametric. "variables": { "name": number | "formula" | { "value": 80, "slider": true | { "min", "max", "step" } } }. Formulas use + - * / ^ ( ), numbers with units ("10 mm", "2in", "30deg"), sqrt, abs, round, floor, ceil, min, max, exp, ln, log, sign, mod, pi, sin, cos, tan, asin, acos, atan, atan2 (in degrees), and variable and dimension names. A dimension's "value" may be a formula ("W / 2"); naming a dimension ("name": "width") lets others refer to it. Dimensions without a name get D1, D2…. "slider" puts a slider for the variable on the drawing: dragging it resizes the design live (great for mechanisms and adjustable parts). Lengths are in the sketch's units, angles in degrees. A slider may also have "label" (short text shown instead of the name: "Crank angle"), "unit" (shown after the value; by default ° for an angle, the sketch unit for a length, none for a plain number; "" for none, or any text: "rpm") and "size" (short, medium, long).

Display (how the sketch opens in the editor; the user can toggle each later). Defaults: "grid": false (a clean paper look), "snap": true (keep it: editing needs it), "dimensions": true, "relations": false (badges clutter a concept sketch), "names": false. Change them only for a reason:
- "dimensions": false for an illustration, a presentation or a mechanism demo where labels already say what matters; keep them for parts, plans and anything the user will size.
- "grid": true for a layout on a regular grid (a floor plan, a PCB, a garden in metre squares).
- "relations": true only when the user asks to see or debug the constraints.
- "names": true to show dimension names (W = 80) when formulas refer to them.

Fills: { "at": [x, y], "color": "#cfe3ff", "opacity": 0.35 (default) }
  Colours the closed area of CAD shapes (lines, arcs, circles, ellipses, curves, closed formula curves; construction excluded) around the point "at"; areas with holes inside keep the holes; overlapping outlines make separate areas. The colour follows the area when dimensions change. A fill belongs to the layer of the outline it colours: leave "layer" out and it goes on the topmost layer whose shapes enclose "at" (a fill can't sit on a layer of its own).

Drawing items (all take "color" "#rrggbb" (default black), "opacity" 0–1, "layer", "group" (a name: items with the same group move together), and except arrows and traces "link"):
- text:   { "type": "text", "text": "Ø10 through", "at": P, "size": 4, "align": "center" | "left" | "right", "bold": true, "angle": 0, "box": true | "#fff3b0", "border": true }
          "at" is the middle of the text (or its left / right end with "align"); "size" is the letter height in drawing units; "box" puts the text on an opaque label (true: canvas colour) so it stays readable over lines and fills. Multi-line text: "\\n". "{width}" in a text shows that variable's or dimension's value, live ("{width:1}": one decimal; any formula works).
- arrow:  { "type": "arrow", "from": END, "to": END, "width": 0.5, "head": ${ARROW_HEADS.map(h => `"${h}"`).join(' | ')}, "tips": ${ARROW_TIPS.map(h => `"${h}"`).join(' | ')} (which ends get a head; default "end"), "dash": true, "bend": 0.3 }
          END is [x, y] (free), a point name (attached to that point), { "on": line, "t": 0..1 } (attached at that fraction along the line) or { "on": circle or arc, "angle": degrees } (attached at that angle on it). Attached ends follow the geometry.
          "bend" makes a curved arrow (for motions: "lift", "rotate"): how far its middle bows out, as a fraction of its length (positive: to the left going from "from" to "to"); drawn as a stroke with its heads, grouped, and it can take "link".
- pen / marker: { "type": "pen", "points": [[x, y], ...], "width": 0.4, "dash": true }   freehand ink; marker is a wide translucent highlighter.
- shape:  { "type": "shape", "shape": ${SHAPE_IDS.map(h => `"${h}"`).join(' | ')}, "center": P, "width": 20, "height": 12, "angle": 0, "fill": ${SHAPE_FILLS.map(h => `"${h}"`).join(' | ')}, "outline": 0.4 (or "none" with a fill), "dash": true }
          ready-made drawing shapes (callout is a speech bubble): for highlights, icons, frames, title blocks. Not CAD: no dimensions.
- image:  { "type": "image", "src": "https://…/photo.jpg", "center": P, "width": 40, "height": 30 (default: the picture's proportions), "angle": 0 }
          a picture (PNG, JPEG, WebP, GIF; from a public https link or a data URL; 3 MB at most). Pictures already in a sketch read back as "image:<id>": send that back to keep one.
- trace:  { "type": "trace", "point": P, "width": 0.4, "dash": true }   the path a point of a mechanism can travel (the rest of the sketch moving as its constraints allow): a crank's end draws a circle, a slider a line, a linkage point its coupler curve. The point needs exactly one way to move (fix the frame; leave one degree of freedom). Kept up to date by the editor.
          { "type": "trace", "point": P, "sweep": { "variable": "fold", "from": 0, "to": 90, "steps": 60 } }   for a mechanism driven by a variable (a slider): the path the point takes while the variable runs over the range (drawn once; send it again after changes). If the mechanism can't follow the whole range, the path stops there and the result says where.
"link": a CAD shape id (line, circle, arc), a part (a group id: bar, rectangle, polyline… through its first line, a bar's axis) or a point name: the item follows it. On a line or a part it keeps its place relative to it, moving and turning with it (paint on a bar swings with the bar; { "to": line, "t": 0..1 } picks the spot along a line); on a point it moves with the point but doesn't turn; on a circle or arc it moves with the centre and scales with the radius (a ring drawn around a hole grows with it). Text stays upright when its line turns.
Sizes and widths are in drawing units. Left out, they follow the drawing's size (its largest side, D): text 3% of D, pen 0.4%, marker 2.5%, arrows and shape outlines 0.35%, rounded to 1, 2 or 5 × 10ⁿ.

Conventions (what decides directions):
- x to the right, y UP. Angles in degrees, counter-clockwise from +x.
- A line runs from "from" to "to"; that is its direction. "angle" (unsigned) is the angle between the two lines' directions, 0–180: it doesn't care about turning sense. "angle" with "signed": true is the turn from a's direction to b's, counter-clockwise positive, -180–180: use it to drive a crank (a full turn works, and it never flips). Two points [P, Q] as "a" / "b" give the direction from P to Q.
- An arc runs counter-clockwise from "from" to "to" unless "clockwise": true. "start_angle" / "end_angle" are measured from +x, counter-clockwise.
- A bar's side1 runs on its left (going from "from" to "to"), side2 on its right; cap1 is at "from", cap2 at "to".
- Offsets: "value" is the positive distance; each copy keeps the side it is drawn on.
- Distances with "axis" are horizontal / vertical and always positive (no sign).

What is kept and what is converted:
- What you send is stored with the sketch, word for word: get_sketch returns it exactly (same ids, groups, items, order) while nobody changed the drawing in OnSketch ("exact": true). Every result reports from the stored sketch, solved again, with its revision and updated_at; compare them to notice changes made in OnSketch.
- Once the user edits the drawing in OnSketch, get_sketch works the spec out from the drawing ("exact": false), keeping the names you gave, in a plainer form: groups become their parts (a rectangle "frame" → lines "frame.bottom", "frame.right"…; a bar → its axis, sides and caps; a polygon → its sides, circle and relations; mirror copies → shapes with "symmetric"), points get the names of the shapes they belong to, a distance between a line's own ends reads as "length", arcs give their ends as points. Edit by those names from then on.
- The solver moves points to meet the constraints: the stored coordinates are the solved ones. Values and positions to rely on are in the results ("values", check_sketch "points"), not in the coordinates you sent.

How motion is solved:
- Changing a variable (a slider, check_sketch "values", a sweep, edit_sketch) is solved continuously: in small steps from where the sketch is, following the motion (predictor-corrector), so a mechanism keeps its configuration through toggle positions and doesn't jump to its mirror image. If a value can't be reached, the sketch stays at the last position that solves and the result says how far it got.
- check_sketch "sweep" reports where the mechanism fails and warns about any step where points jump or suddenly turn back (a likely switch of configuration); "render" shows pictures at chosen values.
- A slider's "max_jump" (in the variable's unit) limits how far one solve moves in the editor; a press far along the track is reached in steps of that size.
- A "trace" of a point a slider drives follows the slider's range by itself (or the "sweep" you give); OnSketch keeps it up to date when the mechanism changes.

How to make it look good (a concept sketch, not a bare technical drawing):
- Background: a paper tone ("background": "#f7f3ea" or "#fbfaf7") rather than pure white.
- Palette: 3 to 5 harmonious colours plus dark grey for text (#2b2d33). One soft colour per part or material (fills, opacity 0.35 to 0.6; 0.8 to 0.9 for small solid parts), one accent colour (red-orange or blue) kept for arrows, callouts and what moves. Same part, same colour everywhere.
- Layers, bottom to top: "Paint" (marker shading, decorative shapes, context), the CAD layers (a fill belongs to the layer of its outline and is drawn under its lines), "Notes" (text, arrows, callouts). Paint under the lines keeps the geometry readable. Shapes on one layer cut each other into areas: put parts that overlap (the links of a mechanism, a lid over a box) on layers of their own, so each keeps one whole colour.
- Depth and finish: a marker stroke along one side of a part as shading, a pen line for small details (handles, seams, springs, cables), ready-made shapes for context (a wall, the ground, a person's hand, a sun) instead of CAD.
- Text: a bold title above the drawing, short labels outside the geometry, each with an arrow attached to what it names; "box": true where text crosses lines or fills; one or two text sizes only. Line labels up with each other.
- Motion: a bent arrow ("bend") beside each moving part, a "trace" of the point whose path matters, in the accent colour.
- Composition: leave a margin round the drawing, keep notes out of the way of the parts, don't overcrowd: fewer, clearer items beat many.
- Keep the default thin CAD lines (no "weight" / "line_weight").
- Look at the returned picture and improve it (colours, overlaps, label positions) before calling it done.

How to draw well:
1. Draw at the real size with correct coordinates: the solver only fine-tunes. Constraints are optional; add the dimensions that matter (overall size, hole sizes and positions) so the user can edit them later.
2. Don't repeat a constraint another already implies (a rectangle's sides are already horizontal / vertical; "equal" plus two equal "length"s is one too many): repeated constraints are refused.
3. A closed outline (so it can be filled) is shapes whose ends meet: reuse points or the exact same coordinates.
4. "fix" one point (for example the bottom-left corner) and dimension the rest for a fully defined sketch. For a mechanism, fix the frame and leave the moving parts their freedom.
5. Use the right tool: mirror for symmetric parts, patterns for repeated holes or teeth, polygons for nuts, curves for organic shapes, variables (with a slider) for the sizes a user will want to change.
6. Keep the CAD minimal and put the look in the paint (see above): name parts with text linked to them, point at features with arrows attached to them, colour areas with fills, notes on their own layer.
7. If a call is refused, read the problems: each names the shape, constraint or drawing item to fix (for a contradiction: the constraints whose removal fixes it).
8. Look at the picture each result returns. For mechanisms, use check_sketch with a "sweep" of the driving variable to check the whole range of motion (and "render" a few positions) before telling the user it works.
9. To change a saved sketch, use edit_sketch with ids (only what changes; "dry_run": true to see the result first); it keeps what the user changed in OnSketch.
10. Last step, always: check_sketch with the saved sketch's "id" (and the sweep, for a mechanism): it checks what was stored, as the user will open it.

Example (a 60 × 30 mm plate with rounded right end and a 6 mm hole, filled, with a linked label and an arrow on the hole):
{ "points": { "a": [0,0], "b": [45,0], "c": [45,30], "d": [0,30] },
  "shapes": [
    { "id": "bottom", "type": "line", "from": "a", "to": "b" },
    { "id": "end", "type": "arc", "center": [45,15], "from": "b", "to": "c" },
    { "id": "top", "type": "line", "from": "c", "to": "d" },
    { "id": "left", "type": "line", "from": "d", "to": "a" },
    { "id": "hole", "type": "circle", "center": [15,15], "d": 6 } ],
  "constraints": [
    { "type": "horizontal", "line": "bottom" }, { "type": "horizontal", "line": "top" }, { "type": "vertical", "line": "left" },
    { "type": "tangent", "a": "bottom", "b": "end" }, { "type": "tangent", "a": "top", "b": "end" },
    { "type": "length", "line": "bottom", "value": 45 }, { "type": "length", "line": "left", "value": 30 },
    { "type": "diameter", "shape": "hole", "value": 6 }, { "type": "fix", "point": "a" },
    { "type": "distance", "a": "a", "b": "hole.center", "axis": "x", "value": 15 },
    { "type": "distance", "a": "a", "b": "hole.center", "axis": "y", "value": 15 } ],
  "layers": ["Part", "Notes"],
  "fills": [ { "at": [35, 15], "color": "#cfe3ff" } ],
  "drawing": [
    { "type": "text", "text": "Ø6 through", "at": [15, 40], "size": 3, "box": true, "link": "hole", "layer": "Notes" },
    { "type": "arrow", "from": [15, 37], "to": { "on": "hole", "angle": 90 }, "color": "#d63a3a", "layer": "Notes" },
    { "type": "text", "text": "MOUNTING PLATE", "at": [30, -6], "size": 3.5, "bold": true, "link": "bottom", "layer": "Notes" } ] }

Mechanism example (a crank and slider: a simple CAD skeleton of bars driven by a slider for the crank angle; the look comes from paint: coloured parts, a shaded ground, labels, a motion arrow and the slider's traced path; check it over a full turn):
{ "variables": { "turn": { "value": 60, "slider": { "min": 0, "max": 360, "step": 5, "max_jump": 10, "label": "Crank angle" } } },
  "background": "#f7f3ea",
  "layers": ["Paint", "Frame", "Crank", "Rod", "Paths"],
  "points": { "o": [0, 0] },
  "shapes": [
    { "id": "rail", "type": "line", "from": [-15, 0], "to": [60, 0], "construction": true, "layer": "Frame" },
    { "id": "crank", "type": "bar", "from": "o", "to": [5, 8.660254], "width": 6, "hole": 2, "layer": "Crank" },
    { "id": "rod", "type": "bar", "from": "crank.end", "to": [28.452079, 0], "width": 5, "hole": 2, "layer": "Rod" } ],
  "constraints": [
    { "id": "pivot", "type": "fix", "point": "o" }, { "type": "fix", "point": "rail.start" }, { "type": "fix", "point": "rail.end" },
    { "id": "crank_len", "type": "length", "line": "crank.axis", "value": 10, "name": "r" },
    { "id": "rod_len", "type": "length", "line": "rod.axis", "value": 25 },
    { "id": "on_rail", "type": "on", "point": "rod.end", "shape": "rail" },
    { "id": "drive", "type": "angle", "a": "rail", "b": "crank.axis", "value": "turn", "signed": true } ],
  "fills": [ { "at": [2.5, 4.33], "color": "#f2a65a", "opacity": 0.85 }, { "at": [16.73, 4.33], "color": "#7fb3e6", "opacity": 0.85 } ],
  "drawing": [
    { "id": "ground", "type": "marker", "points": [[-15, -2.2], [60, -2.2]], "color": "#cfc4ae", "layer": "Paint" },
    { "id": "slide_path", "type": "trace", "point": "rod.end", "color": "#e4572e", "layer": "Paths" },
    { "id": "turn_arrow", "type": "arrow", "from": [-12, 4], "to": [-3, 13], "bend": 0.35, "color": "#e4572e", "layer": "Paths" },
    { "id": "title", "type": "text", "text": "Crank and slider", "at": [22, 24], "size": 3.5, "bold": true, "color": "#2b2d33", "layer": "Paths" },
    { "id": "crank_label", "type": "text", "text": "crank r = {r}", "at": [-12, 16], "size": 2.5, "color": "#2b2d33", "box": true, "layer": "Paths" },
    { "id": "rod_label", "type": "text", "text": "rod", "at": [26, 12], "size": 2.5, "color": "#2b2d33", "box": true, "link": "rod", "layer": "Paths" } ] }
Then: check_sketch { "spec": …, "sweep": { "variable": "turn", "from": 0, "to": 360, "steps": 36 }, "points": ["rod.end"], "render": [0, 90, 180] }; create_sketch; finally check_sketch { "id": …, "sweep": … } on the saved sketch.

Orbit example (an ellipse with the sun on a focus; the planet on the ellipse, driven round by a slider for its angle seen from the sun; for paths no ellipse makes, use a "formula" shape and put the planet "on" it with "t": "T"):
{ "variables": { "a": 60, "b": 45, "T": { "value": 30, "slider": { "min": 0, "max": 360, "step": 5 } } },
  "layers": ["Orbit", "Bodies", "Notes"],
  "shapes": [
    { "id": "orbit", "type": "ellipse", "center": [0, 0], "rx": 60, "ry": 45, "layer": "Orbit" },
    { "id": "ref", "type": "line", "from": "orbit.f1", "to": [59.68627, 0], "construction": true, "layer": "Orbit" },
    { "id": "ray", "type": "line", "from": "orbit.f1", "to": [58.269656, 10.729123], "construction": true, "layer": "Orbit" },
    { "id": "sun", "type": "circle", "center": "orbit.f1", "r": 6, "layer": "Bodies" },
    { "id": "planet", "type": "circle", "center": "ray.end", "r": 3, "layer": "Bodies" } ],
  "constraints": [
    { "type": "fix", "point": "orbit.center" }, { "type": "angle", "shape": "orbit", "value": 0 },
    { "type": "radius", "shape": "orbit", "axis": "x", "value": "a" }, { "type": "radius", "shape": "orbit", "axis": "y", "value": "b" },
    { "type": "horizontal", "line": "ref" }, { "type": "length", "line": "ref", "value": 20 },
    { "type": "on", "point": "ray.end", "shape": "orbit" },
    { "id": "drive", "type": "angle", "a": "ref", "b": "ray", "value": "T", "signed": true },
    { "type": "radius", "shape": "sun", "value": 6 }, { "type": "radius", "shape": "planet", "value": 3 } ],
  "fills": [ { "at": [39.68627, 0], "color": "#ffc83d", "opacity": 0.9 }, { "at": [58.269656, 10.729123], "color": "#3d8bff", "opacity": 0.9 } ],
  "drawing": [ { "type": "text", "text": "Sun", "at": [39.68627, -10], "size": 4, "link": "sun", "layer": "Notes" },
    { "type": "text", "text": "a = {a}, b = {b}", "at": [0, -52], "size": 3.5, "layer": "Notes" } ] }`;

export const INSTRUCTIONS = `OnSketch is a parametric 2D sketcher (onsketch.io). These tools draw sketches in the user's OnSketch account and give back a link where they can open and edit them (drag, change dimensions, export to SVG, PNG, PDF or DXF), with a picture of the result.
Use check_sketch to try a draft or check a mechanism over its range (nothing saved), create_sketch for a new drawing, edit_sketch to change part of one (by id), update_sketch to replace one, get_sketch to read one (with its solved values), export_sketch for PNG / SVG / DXF, list_sketches to find one. Always give the user the link from the result.
The sketch format (the "spec" these tools take) is in create_sketch's description.`;

const pointSchema = { description: 'A point: a name, a shape point like "plate.tl", or [x, y].', anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }] };
const numOrFormula = { anyOf: [{ type: 'number' }, { type: 'string', description: 'a formula, e.g. "W / 2"' }] };
const refSchema = { description: 'A point (name or [x, y]), a shape id, or (angle) two points [P, P].', anyOf: [{ type: 'string' }, { type: 'array', items: { anyOf: [{ type: 'number' }, { type: 'string' }, { type: 'array', items: { type: 'number' } }] }, minItems: 2, maxItems: 2 }] };
const arrowEndSchema = { description: 'An arrow end: [x, y], a point name, { "on": line, "t" } or { "on": circle/arc, "angle" }.', anyOf: [
  { type: 'string' }, { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
  { type: 'object', properties: { on: { type: 'string' }, t: { type: 'number' }, angle: { type: 'number' } }, required: ['on'] }] };
const SPEC_SCHEMA = {
  type: 'object',
  description: 'The drawing, in the OnSketch sketch format (described in create_sketch).',
  properties: {
    units: { type: 'string', enum: ['mm', 'cm', 'm', 'km', 'in', 'ft', 'mi'] },
    points: { type: 'object', additionalProperties: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } },
    shapes: {
      type: 'array', minItems: 1,
      items: {
        type: 'object', required: ['type'],
        properties: {
          type: { type: 'string', enum: SHAPE_TYPES }, id: { type: 'string' }, construction: { type: 'boolean' },
          from: pointSchema, to: pointSchema, center: pointSchema, at: pointSchema,
          points: { type: 'array', items: pointSchema }, closed: { type: 'boolean' },
          corner: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, width: numOrFormula, height: { type: 'number' }, hole: numOrFormula,
          r: { type: 'number' }, d: { type: 'number' }, start_angle: { type: 'number' }, end_angle: { type: 'number' }, clockwise: { type: 'boolean' },
          layer: { type: 'string' }, line_style: { type: 'string', enum: LINE_STYLE_IDS }, weight: { type: 'number' },
          c1: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, c2: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
          smooth: { type: 'boolean' }, sides: { type: 'integer' }, side: { type: 'number' }, angle: numOrFormula,
          of: { type: 'array', items: { type: 'string' } }, axis: { type: 'string' },
          kind: { type: 'string', enum: ['linear', 'circular', 'points'] },
          count: numOrFormula, spacing: numOrFormula, along: { type: 'string' }, count2: numOrFormula, spacing2: numOrFormula, angle2: numOrFormula, along2: { type: 'string' },
          total_angle: numOrFormula, origin: pointSchema, targets: { type: 'array', items: pointSchema },
          rx: { type: 'number' }, ry: { type: 'number' },
          x: { type: 'string', description: 'formula: x(t)' }, y: { type: 'string', description: 'formula: y(t)' },
          t: { type: 'array', items: numOrFormula, minItems: 2, maxItems: 2, description: 'formula: [from, to] (degrees for trigonometry)' }, samples: { type: 'integer' },
        },
      },
    },
    constraints: {
      type: 'array',
      items: {
        type: 'object', required: ['type'],
        properties: {
          type: { type: 'string', enum: CONSTRAINT_TYPES },
          a: refSchema, b: refSchema, point: pointSchema,
          line: { type: 'string' }, shape: { type: 'string' }, axis: { type: 'string', description: 'For symmetric / mirrored: the axis line id. For distance, and an ellipse radius: "x" or "y".' },
          value: numOrFormula, internal: { type: 'boolean' }, signed: { type: 'boolean' },
          mode: { type: 'string', enum: ['gap', 'radial'] }, at: { type: 'string', enum: ['start', 'end'] },
          param: { type: 'string', enum: ['r', 'start_angle', 'end_angle', 'rx', 'ry', 'angle'] },
          which: { type: 'integer', enum: [1, 2] }, t: numOrFormula,
          pairs: { type: 'array', items: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 } },
          name: { type: 'string' }, reference: { type: 'boolean' }, id: { type: 'string' },
        },
      },
    },
    variables: { type: 'object', description: 'name → number, formula, or { "value", "slider" }.', additionalProperties: { anyOf: [{ type: 'number' }, { type: 'string' }, { type: 'object', properties: { value: numOrFormula, slider: { anyOf: [{ type: 'boolean' }, { type: 'object', properties: { min: { type: 'number' }, max: { type: 'number' }, step: { type: 'number' }, max_jump: { type: 'number', description: 'most the slider moves per solve in the editor' }, label: { type: 'string', description: 'text shown on the slider (default: the variable name)' }, unit: { type: 'string', description: 'unit shown after the value; "" for none; default: worked out (° for an angle, the sketch unit for a length)' }, size: { type: 'string', enum: ['short', 'medium', 'long'] } } }] } }, required: ['value'] }] } },
    display: { type: 'object', properties: { grid: { type: 'boolean' }, snap: { type: 'boolean' }, dimensions: { type: 'boolean' }, relations: { type: 'boolean' }, names: { type: 'boolean' } } },
    layers: { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'object', properties: { name: { type: 'string' }, visible: { type: 'boolean' }, opacity: { type: 'number' } }, required: ['name'] }] } },
    background: { type: 'string', description: 'Canvas colour, "#rrggbb".' },
    line_weight: { type: 'number', description: 'CAD line width in screen px for the whole sketch (default 1.4; leave it out).' },
    fills: {
      type: 'array',
      items: { type: 'object', required: ['at'], properties: { at: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, color: { type: 'string' }, opacity: { type: 'number' }, layer: { type: 'string' } } },
    },
    drawing: {
      type: 'array',
      items: {
        type: 'object', required: ['type'],
        properties: {
          type: { type: 'string', enum: DRAWING_TYPES },
          text: { type: 'string' }, at: pointSchema, center: pointSchema, size: { type: 'number' },
          align: { type: 'string', enum: ['center', 'left', 'right'] }, bold: { type: 'boolean' }, angle: { type: 'number' },
          box: { anyOf: [{ type: 'boolean' }, { type: 'string' }] }, border: { type: 'boolean' },
          from: arrowEndSchema, to: arrowEndSchema, head: { type: 'string', enum: ARROW_HEADS }, tips: { type: 'string', enum: ARROW_TIPS },
          points: { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } },
          shape: { type: 'string', enum: SHAPE_IDS }, width: { type: 'number' }, height: { type: 'number' },
          fill: { type: 'string', enum: SHAPE_FILLS }, outline: { anyOf: [{ type: 'number' }, { type: 'string', enum: ['none'] }] }, dash: { type: 'boolean' },
          id: { type: 'string' }, bend: { type: 'number' },
          sweep: { type: 'object', properties: { variable: { type: 'string' }, from: { type: 'number' }, to: { type: 'number' }, steps: { type: 'integer' } }, required: ['variable', 'from', 'to'] },
          color: { type: 'string' }, opacity: { type: 'number' }, layer: { type: 'string' }, group: { type: 'string' },
          link: { anyOf: [{ type: 'string' }, { type: 'object', properties: { to: { type: 'string' }, t: { type: 'number' } }, required: ['to'] }] },
          src: { type: 'string', description: 'image: https link, data URL, or "image:<id>".' }, point: pointSchema,
        },
      },
    },
  },
  required: ['shapes'],
};

const previewProp = { type: 'boolean', description: 'Return a picture of the result (default true).' };
const idProp = { type: 'string', description: 'The sketch id, or its OnSketch link.' };
const CHANGES_SCHEMA = {
  type: 'object',
  description: 'What to change. Items are matched by "id" (or by position: a number, as get_sketch lists them).',
  properties: {
    variables: { type: 'object', description: 'name → new value (number, formula, or { "value", "slider" }); null removes the variable.', additionalProperties: {} },
    add: { type: 'object', description: 'Items to add, as in the spec.', properties: { points: { type: 'object' }, shapes: { type: 'array', items: { type: 'object' } }, constraints: { type: 'array', items: { type: 'object' } }, drawing: { type: 'array', items: { type: 'object' } }, fills: { type: 'array', items: { type: 'object' } }, layers: { type: 'array' } } },
    remove: { type: 'object', description: 'Ids (or positions) to remove. Removing a shape also removes the constraints that use it.', properties: { points: { type: 'array' }, shapes: { type: 'array' }, constraints: { type: 'array' }, drawing: { type: 'array' }, fills: { type: 'array' }, layers: { type: 'array' } } },
    update: { type: 'object', description: 'Fields to change on existing items: [{ "id": …, field: new value, field: null (removes it) }].', properties: { points: { type: 'object' }, shapes: { type: 'array', items: { type: 'object' } }, constraints: { type: 'array', items: { type: 'object' } }, drawing: { type: 'array', items: { type: 'object' } }, fills: { type: 'array', items: { type: 'object' } } } },
    replace: { type: 'object', description: 'Whole parts to replace: "drawing", "fills", "layers", "display", "background", "units".', properties: { drawing: { type: 'array' }, fills: { type: 'array' }, layers: { type: 'array' }, display: { type: 'object' }, background: { type: 'string' }, units: { type: 'string' } } },
  },
};

export const TOOLS = [
  {
    name: 'create_sketch',
    title: 'Create a sketch',
    description: `Draws a new 2D sketch in the user's OnSketch account and returns a link to open and edit it, with a picture of the result. Use it whenever the user wants something drawn: a part, a plan, a layout, a mechanism, a concept sketch with real sizes. Try a draft with check_sketch first when it is complex (nothing is saved there).\n\nVisibility: on the free plan sketches are public (listed in the OnSketch library); private sketches need a paid OnSketch plan. Leave "visibility" out to get private when the user's plan allows it; if the result says the sketch would be public, ask the user before calling again with "visibility": "public".\n\n${FORMAT}`,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Title shown in OnSketch, 3 to 80 characters.' },
        description: { type: 'string', description: 'One or two sentences on what the sketch shows, 10 to 500 characters.' },
        visibility: { type: 'string', enum: ['private', 'public'], description: 'Leave out unless the user chose.' },
        spec: SPEC_SCHEMA,
        preview: previewProp,
      },
      required: ['title', 'description', 'spec'],
    },
    annotations: { title: 'Create a sketch', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'edit_sketch',
    title: 'Change part of a sketch',
    description: 'Changes part of one of the user\'s sketches: add, remove or update shapes, constraints, drawing items, fills, points and variables by id, or replace the drawing, fills or layers, without resending the rest. Applied to the sketch as it is now, so changes the user made in OnSketch meanwhile are kept (pass "revision" to refuse if it changed instead). Give items an "id" when you create them so they are easy to change later. Returns a picture of the result.',
    inputSchema: {
      type: 'object',
      properties: { id: idProp, revision: { type: 'integer', description: 'Optional: refuse if the sketch is no longer at this revision.' }, changes: CHANGES_SCHEMA, preview: previewProp, dry_run: { type: 'boolean', description: 'Build and show the result (picture, values, problems) without saving.' } },
      required: ['id', 'changes'],
    },
    annotations: { title: 'Change part of a sketch', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'update_sketch',
    title: 'Replace a sketch',
    description: 'Replaces the whole drawing of one of the user\'s sketches with a new spec (same format as create_sketch). Prefer edit_sketch for changes to part of it. Read it with get_sketch first and send the revision it gave; the previous drawing stays in the sketch\'s version history.',
    inputSchema: {
      type: 'object',
      properties: { id: idProp, revision: { type: 'integer', description: 'The revision get_sketch returned; refused if the sketch changed since.' }, spec: SPEC_SCHEMA, preview: previewProp },
      required: ['id', 'revision', 'spec'],
    },
    annotations: { title: 'Replace a sketch', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'check_sketch',
    title: 'Check a sketch or mechanism',
    description: 'Builds a spec without saving it (or loads a saved sketch by id) and reports what it gives: problems, degrees of freedom, solved values, shapes still free, and the positions of the points you name. With "values", solves it at other variable values; with "sweep", moves one variable over a range step by step (as a slider would) and reports where each point goes and where the mechanism fails, if it does. "render" returns pictures (at the current values, or at the listed values of the swept variable). Use it to try a draft, or to check that a mechanism works over its whole range, before saving.',
    inputSchema: {
      type: 'object',
      properties: {
        spec: SPEC_SCHEMA,
        id: { type: 'string', description: 'A saved sketch instead of a spec.' },
        values: { type: 'object', description: 'Variable name → number: solve at these values.', additionalProperties: { type: 'number' } },
        sweep: { type: 'object', description: 'Move one variable over a range.', properties: { variable: { type: 'string' }, from: { type: 'number' }, to: { type: 'number' }, steps: { type: 'integer', description: 'Default 20, at most 200.' } }, required: ['variable', 'from', 'to'] },
        points: { type: 'array', items: { type: 'string' }, description: 'Point names (or "shape.end"…) to report positions of.' },
        render: { anyOf: [{ type: 'boolean' }, { type: 'array', items: { type: 'number' }, maxItems: 4 }], description: 'true: a picture now; a list: pictures at those values of the swept variable (at most 4).' },
        dimensions: { type: 'boolean', description: 'Pictures show the dimensions.' },
      },
    },
    annotations: { title: 'Check a sketch or mechanism', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'get_sketch',
    title: 'Read a sketch',
    description: 'Reads one of the user\'s sketches (or a public one) as a spec in the create_sketch format, with its revision, link, solved values (variables and named dimensions), degrees of freedom and the shapes still free to move. While nobody changed it in OnSketch, the spec is exactly the one last sent (same ids, groups and items); otherwise it is worked out from the drawing, keeping the names given.',
    inputSchema: { type: 'object', properties: { id: idProp }, required: ['id'] },
    annotations: { title: 'Read a sketch', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'export_sketch',
    title: 'Export a sketch',
    description: 'Exports one of the user\'s sketches (or a public one): "png" a picture to look at (returned as an image), "svg" the SVG text (and the picture), "dxf" DXF text at real size (for CAD and laser cutters). "dimensions": true draws the dimensions too.',
    inputSchema: {
      type: 'object',
      properties: {
        id: idProp,
        format: { type: 'string', enum: ['png', 'svg', 'dxf'], description: 'Default "png".' },
        dimensions: { type: 'boolean', description: 'Draw the dimensions.' },
        width: { type: 'integer', description: 'PNG width in pixels, 300 to 2000 (default 1000).' },
      },
      required: ['id'],
    },
    annotations: { title: 'Export a sketch', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'list_sketches',
    title: 'List my sketches',
    description: 'Lists the user\'s OnSketch sketches, most recently changed first, with their ids and links.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { title: 'List my sketches', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

/** Something to tell the assistant (shown as a tool error it can act on). */
class ToolProblem extends Error {}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * The tools, bound to one caller.
 * store: { plan(), list(), load(id), create(json, details), save(id, json, revision) }
 *   (the methods of app/src/cloud/cloud.js's Cloud).
 */
/** Downloads the https pictures of a spec's drawing and puts them in as
 *  data URLs (the sketch format only takes those). */
export async function inlineImages(spec, fetchImage = globalThis.fetch) {
  const items = Array.isArray(spec?.drawing) ? spec.drawing : [];
  if (!items.some(it => it?.type === 'image' && typeof it.src === 'string' && /^https?:/i.test(it.src))) return spec;
  const drawing = [];
  for (const [i, it] of items.entries()) {
    if (!(it?.type === 'image' && typeof it.src === 'string' && /^https?:/i.test(it.src))) { drawing.push(it); continue; }
    const where = `drawing[${i}] (image)`;
    let url;
    try { url = new URL(it.src); } catch { throw new ToolProblem(`${where}: "${it.src}" isn't a link.`); }
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || /^(localhost|.*\.local|.*\.internal)$/.test(host) || /^[\d.]+$|:/.test(host)) {
      throw new ToolProblem(`${where}: pictures are downloaded from public https links only.`);
    }
    let res;
    try { res = await fetchImage(url.href, { redirect: 'follow', signal: AbortSignal.timeout?.(10000) }); }
    catch { throw new ToolProblem(`${where}: couldn't download ${url.href}.`); }
    if (!res.ok) throw new ToolProblem(`${where}: ${url.href} answered ${res.status}.`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > IMAGE_MAX_BYTES) throw new ToolProblem(`${where}: the picture is over ${IMAGE_MAX_BYTES / 1048576} MB.`);
    const sniff = bytes[0] === 0x89 && bytes[1] === 0x50 ? 'image/png' : bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg'
      : bytes[0] === 0x47 && bytes[1] === 0x49 ? 'image/gif' : bytes[8] === 0x57 && bytes[9] === 0x45 ? 'image/webp' : null;
    const type = sniff || String(res.headers?.get?.('content-type') || '').split(';')[0].trim();
    if (!IMAGE_TYPES.includes(type)) throw new ToolProblem(`${where}: ${url.href} isn't a PNG, JPEG, WebP or GIF picture (SVG isn't accepted).`);
    let bin = '';
    for (let k = 0; k < bytes.length; k += 0x8000) bin += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
    drawing.push({ ...it, src: `data:${type};base64,${btoa(bin)}` });
  }
  return { ...spec, drawing };
}

/** Base64 of bytes (PNG pictures in tool results). */
function base64(bytes) {
  let bin = '';
  for (let k = 0; k < bytes.length; k += 0x8000) bin += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
  return btoa(bin);
}

const LISTS = ['shapes', 'constraints', 'drawing', 'fills'];

/**
 * Applies edit_sketch's changes to a spec (a copy is returned).
 * @returns {{ spec, notes: string[] }}  @throws {ToolProblem}
 */
export function applyChanges(spec, changes) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new ToolProblem('"changes" is an object with "add", "remove", "update", "replace" and/or "variables".');
  const out = JSON.parse(JSON.stringify(spec));
  const problems = [], notes = [];
  const known = new Set(['add', 'remove', 'update', 'replace', 'variables']);
  for (const k of Object.keys(changes)) if (!known.has(k)) problems.push(`changes.${k}: unknown (use add, remove, update, replace, variables).`);
  const find = (list, ref) => {
    if (Number.isInteger(ref)) return ref >= 0 && ref < list.length ? ref : -1;
    return list.findIndex(it => it && it.id === ref);
  };
  const refersTo = (item, id) => JSON.stringify(item, (k, v) => (k === 'text' || k === 'src' ? undefined : v)).match(new RegExp(`"${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\.[^"]*)?"`)) != null;

  // variables: merge (null removes)
  if (changes.variables != null) {
    if (typeof changes.variables !== 'object' || Array.isArray(changes.variables)) problems.push('changes.variables: name → value (or null to remove).');
    else {
      out.variables ??= {};
      for (const [n, v] of Object.entries(changes.variables)) { if (v === null) delete out.variables[n]; else out.variables[n] = v; }
      if (!Object.keys(out.variables).length) delete out.variables;
    }
  }
  // remove
  const rm = changes.remove || {};
  for (const list of LISTS) {
    for (const ref of rm[list] || []) {
      const arr = out[list] || [];
      const i = find(arr, ref);
      if (i < 0) { problems.push(`changes.remove.${list}: no item ${JSON.stringify(ref)}.`); continue; }
      const [gone] = arr.splice(i, 1);
      if (list === 'shapes' && gone?.id) {
        const before = (out.constraints || []).length;
        out.constraints = (out.constraints || []).filter(c => !refersTo(c, gone.id));
        if (before !== out.constraints.length) notes.push(`Removing "${gone.id}" also removed ${before - out.constraints.length} constraint(s) that used it.`);
        for (const sh of out.shapes || []) if (Array.isArray(sh.of)) sh.of = sh.of.filter(x => x !== gone.id);
      }
    }
  }
  for (const name of rm.points || []) { if (out.points && name in out.points) delete out.points[name]; else problems.push(`changes.remove.points: no point "${name}".`); }
  for (const name of rm.layers || []) {
    const i = (out.layers || []).findIndex(l => (typeof l === 'string' ? l : l?.name) === name);
    if (i < 0) problems.push(`changes.remove.layers: no layer "${name}".`); else out.layers.splice(i, 1);
  }
  // update: merge fields (null removes a field)
  const up = changes.update || {};
  for (const list of LISTS) {
    for (const patch of up[list] || []) {
      if (!patch || typeof patch !== 'object' || patch.id == null) { problems.push(`changes.update.${list}: each item is { "id": …, fields to change }.`); continue; }
      const arr = out[list] || [];
      const i = find(arr, patch.id);
      if (i < 0) { problems.push(`changes.update.${list}: no item ${JSON.stringify(patch.id)}.`); continue; }
      for (const [k, v] of Object.entries(patch)) {
        if (k === 'id' && !Number.isInteger(patch.id)) continue;
        if (k === 'id') continue;
        if (v === null) delete arr[i][k]; else arr[i][k] = v;
      }
    }
  }
  if (up.points) for (const [n, v] of Object.entries(up.points)) { out.points ??= {}; if (v === null) delete out.points[n]; else out.points[n] = v; }
  // add
  const add = changes.add || {};
  for (const list of LISTS) {
    if (add[list] == null) continue;
    if (!Array.isArray(add[list])) { problems.push(`changes.add.${list}: a list.`); continue; }
    out[list] = [...(out[list] || []), ...add[list]];
  }
  if (add.points) out.points = { ...(out.points || {}), ...add.points };
  if (add.layers) out.layers = [...(out.layers || []), ...add.layers];
  // replace whole parts
  const rep = changes.replace || {};
  for (const [k, v] of Object.entries(rep)) {
    if (!['drawing', 'fills', 'layers', 'display', 'background', 'units'].includes(k)) { problems.push(`changes.replace.${k}: only drawing, fills, layers, display, background and units can be replaced (use update_sketch for everything).`); continue; }
    if (v === null) delete out[k]; else out[k] = v;
  }
  if (problems.length) throw new ToolProblem(`Nothing was changed:\n- ${problems.join('\n- ')}`);
  return { spec: out, notes };
}

/**
 * The tools, bound to one caller.
 * store: { plan(), list(), load(id), create(json, details), save(id, json, revision) }
 *   (the methods of app/src/cloud/cloud.js's Cloud).
 * renderPng(svg, width) → PNG bytes (index.ts: resvg); null: no pictures.
 * @param {any} store
 * @param {{ appUrl?: string, fetchImage?: Function, renderPng?: ((svg: string, width: number) => Promise<Uint8Array>) | null }} [options]
 */
export function createTools(store, { appUrl = 'https://onsketch.io', fetchImage = globalThis.fetch, renderPng = null } = {}) {
  const link = (id) => `${appUrl}/app/?project=${encodeURIComponent(id)}`;
  const idOf = (v) => {
    const m = typeof v === 'string' && v.match(UUID);
    if (!m) throw new ToolProblem('"id" must be a sketch id (a UUID) or an OnSketch link containing one.');
    return m[0].toLowerCase();
  };
  const fail = (e) => {
    if (e instanceof SpecError) return new ToolProblem(`The sketch could not be drawn. Fix these and call again:\n- ${e.problems.join('\n- ')}`);
    return e;
  };
  /** Builds a spec (pictures from links downloaded first). */
  const build = async (spec, title, images = null, tolerateOver = false) => {
    const sent = await inlineImages(spec, fetchImage);
    try { return { ...buildFromSpec(sent, { title, images, tolerateOver }), sent }; }
    catch (e) { throw fail(e); }
  };
  const picture = async (project, { dimensions = false, width = 900 } = {}) => {
    if (!renderPng) return null;
    const svg = sketchSVG(project, { dimensions });
    if (!svg) return null;
    try { return await renderPng(svg, width); } catch { return null; }
  };
  /** The library / My sketches card picture, as the editor makes it when
   *  saving (so sketches made here show one before anyone opens them). */
  const thumbnail = async (pid, project) => {
    if (!renderPng || typeof store.uploadThumbnail !== 'function') return;
    try {
      const svg = sketchThumbnailSVG(project);
      if (!svg) return;
      const png = await renderPng(svg, 640);
      await store.uploadThumbnail(pid, new Blob([png], { type: 'image/png' }));
    } catch { /* the card just has no picture yet */ }
  };
  const summary = (report) => {
    const extra = [report.drawing ? `${report.drawing} drawing item${report.drawing === 1 ? '' : 's'}` : '', report.fills ? `${report.fills} fill${report.fills === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
    const lines = [`${report.shapes} shape${report.shapes === 1 ? '' : 's'}, ${report.constraints} constraint${report.constraints === 1 ? '' : 's'}${extra ? `, ${extra}` : ''}; ${report.state === 'fully' ? 'fully defined' : `${report.dof} degree${report.dof === 1 ? '' : 's'} of freedom left`}.`];
    for (const w of report.warnings) if (!/degrees? of freedom left/.test(w)) lines.push(`Note: ${w}`);
    return lines.join('\n');
  };
  /** Where a saved sketch stands now, for a conflict message. */
  const standing = async (pid) => {
    try {
      const row = await store.load(pid);
      const p = Project.fromJSON(row.data);
      const s = p.active();
      const { spec, exact } = readSpec(p);
      const ids = [...(spec.shapes || []), ...(spec.drawing || [])].map(x => x.id).filter(Boolean).slice(0, 20);
      return `It is now at revision ${row.revision}${row.updated_at ? ` (changed ${row.updated_at})` : ''}: ${s?.entities.length ?? 0} shapes, ${s?.constraints.length ?? 0} relations and dimensions, ${s?.strokes.length ?? 0} drawing items${ids.length ? ` (ids: ${ids.join(', ')})` : ''}${exact ? '' : '; it was edited in OnSketch'}.`;
    } catch { return ''; }
  };
  const dbProblem = async (e, pid = null) => {
    if (e?.name === 'LimitError') return new ToolProblem(`${e.message} The user can delete a sketch at ${appUrl}/app/projects/ or upgrade at ${appUrl}/pricing/.`);
    if (e?.name === 'ConflictError') {
      return new ToolProblem(`The sketch changed while this was being saved (the user may be editing it). ${pid ? await standing(pid) : ''} Nothing was saved. edit_sketch applies changes to the latest version; or call get_sketch and try again.`);
    }
    if (/OnSketch: |at least|at most|Pro/.test(e?.message || '')) return new ToolProblem(e.message);
    return e;
  };
  const loadOwn = async (pid) => {
    let row;
    try { row = await store.load(pid); } catch { throw new ToolProblem('No sketch with this id in the user\'s account.'); }
    if (row.owner_id && store.userId && row.owner_id !== store.userId) throw new ToolProblem('This sketch belongs to someone else; it can be read but not changed. Use create_sketch to make the user their own.');
    return row;
  };
  /** The JSON to save: the built project with the spec it came from,
   *  keeping what the spec leaves out (units, display, tool sizes). */
  const toSave = (project, sent, old = {}) => {
    attachSpec(project, sent);
    const json = project.toJSON();
    if (sent.units == null && old.units) json.units = old.units;
    if (sent.display == null && old.display) json.display = old.display;
    if (old.sizes) json.sizes = { ...json.sizes, ...old.sizes };
    if (old.remixedFrom) json.remixedFrom = old.remixedFrom;
    return json;
  };
  const stateOf = (json) => sketchState(Project.fromJSON(JSON.parse(JSON.stringify(json))));
  /** Reports from what was stored: read back from the database, solved
   *  again, drawn from that solved state, and checked against the build. */
  const result = async (verb, name, pid, saved, report, project, preview, notes = []) => {
    let row = null;
    try { row = await store.load(pid); } catch { /* reported from what was sent */ }
    const stored = Project.fromJSON(JSON.parse(JSON.stringify(row?.data ?? saved.data ?? project.toJSON())));
    const back = readSpec(stored);
    const st = sketchState(stored);                       // solves the stored sketch
    const checks = [];
    if (!back.exact) checks.push('Warning: the stored sketch doesn\'t read back exactly as sent. Check it with get_sketch.');
    if (st.state !== report.state || (st.dof ?? 0) !== (report.dof ?? 0)) checks.push(`Warning: the stored sketch solves as ${st.state} with ${st.dof} degrees of freedom, not ${report.state} / ${report.dof} as built.`);
    const [png] = await Promise.all([preview === false ? null : picture(stored), thumbnail(pid, stored)]);
    const revision = row?.revision ?? saved.revision;
    return {
      text: `${verb} "${name}" (revision ${revision}).\nOpen and edit: ${link(pid)}\n${summary({ ...report, state: st.state, dof: st.dof })}${notes.length ? `\n${notes.join('\n')}` : ''}${checks.length ? `\n${checks.join('\n')}` : ''}${Object.keys(st.values).length ? `\nValues: ${JSON.stringify(st.values)}` : ''}${st.free.length ? `\nStill free to move: ${st.free.join(', ')}` : ''}`,
      data: { id: pid, url: link(pid), revision, updated_at: row?.updated_at ?? null, exact: back.exact, state: st.state, dof: st.dof, warnings: [...report.warnings, ...checks], values: st.values, free: st.free },
      images: png ? [png] : [],
    };
  };

  return {
    async create_sketch({ title, description, visibility, spec, preview }) {
      const name = cleanTitle(title);
      const desc = String(description ?? '').replace(/\s+/g, ' ').trim();
      if (name.length < 3) throw new ToolProblem('"title" needs at least 3 characters.');
      if (desc.length < 10 || desc.length > 500) throw new ToolProblem('"description" must be 10 to 500 characters.');
      if (visibility != null && visibility !== 'private' && visibility !== 'public') throw new ToolProblem('"visibility" is "private" or "public".');
      const { project, report, sent } = await build(spec, name);
      const plan = await store.plan();
      if (plan.limit != null) {
        const rows = await store.list();
        if (rows.length >= plan.limit) throw new ToolProblem(`The user's free plan holds ${plan.limit} sketches and is full. They can delete one at ${appUrl}/app/projects/ or get OnSketch Pro (no limit, private sketches) at ${appUrl}/pricing/.`);
      }
      let vis = visibility;
      if (!vis) {
        if (!plan.canPrivate) throw new ToolProblem(`Not saved yet: on the user's free plan every sketch is public (anyone can see it in the OnSketch library). Ask the user whether that is fine; if so, call create_sketch again with "visibility": "public". Private sketches need OnSketch Pro (${appUrl}/pricing/).`);
        vis = 'private';
      }
      if (vis === 'private' && !plan.canPrivate) throw new ToolProblem(`Private sketches need OnSketch Pro (${appUrl}/pricing/). Ask the user whether a public sketch is fine.`);
      const json = toSave(project, sent);
      let row;
      try { row = await store.create(json, { name, description: desc, visibility: vis }); }
      catch (e) { throw await dbProblem(e); }
      const r = await result(`Saved (${vis}) to the user's OnSketch account:`, name, row.id, { revision: row.revision, data: json }, report, project, preview);
      r.data.visibility = vis;
      return r;
    },

    async update_sketch({ id, revision, spec, preview }) {
      const pid = idOf(id);
      if (!Number.isInteger(revision)) throw new ToolProblem('"revision" is the integer get_sketch returned.');
      const row = await loadOwn(pid);
      if (row.revision !== revision) throw new ToolProblem(`The sketch is no longer at revision ${revision}. ${await standing(pid)} Nothing was saved: call get_sketch, re-apply the change on what is there now, or use edit_sketch.`);
      const { lossless, unsupported } = readSpec(Project.fromJSON(row.data));
      if (!lossless) throw new ToolProblem(`This sketch holds things the sketch format can't carry (${unsupported.join(', ')}); replacing it would lose them. Make the change in OnSketch (${link(pid)}), or create a new sketch.`);
      const old = row.data || {};
      const wasOver = stateOf(old).state === 'over';
      const { project, report, sent } = await build(spec, row.name, old.images || null, wasOver);
      const json = toSave(project, sent, old);
      let saved;
      try { saved = await store.save(pid, json, revision); }
      catch (e) { throw await dbProblem(e, pid); }
      return result('Updated', row.name, pid, { revision: saved.revision, data: json }, report, project, preview);
    },

    async edit_sketch({ id, revision, changes, preview, dry_run = false }) {
      const pid = idOf(id);
      const row = await loadOwn(pid);
      if (revision != null && row.revision !== revision) throw new ToolProblem(`The sketch is no longer at revision ${revision}. ${await standing(pid)} Nothing was changed. Leave "revision" out to apply the change to the sketch as it is now.`);
      const { spec: now, lossless, unsupported } = readSpec(Project.fromJSON(row.data));
      if (!lossless) throw new ToolProblem(`This sketch holds things the sketch format can't carry (${unsupported.join(', ')}); changing it here would lose them. Make the change in OnSketch (${link(pid)}).`);
      const { spec: next, notes } = applyChanges(now, changes);
      const old = row.data || {};
      const wasOver = stateOf(old).state === 'over';
      const { project, report, sent } = await build(next, row.name, old.images || null, wasOver);
      if (dry_run) {
        const st = sketchState(Project.fromJSON(JSON.parse(JSON.stringify(project.toJSON()))));
        const png = preview === false ? null : await picture(project);
        return {
          text: `Dry run: nothing saved ("${row.name}" stays at revision ${row.revision}).\n${summary({ ...report, state: st.state, dof: st.dof })}${notes.length ? `\n${notes.join('\n')}` : ''}${Object.keys(st.values).length ? `\nValues: ${JSON.stringify(st.values)}` : ''}`,
          data: { id: pid, dry_run: true, revision: row.revision, state: st.state, dof: st.dof, warnings: report.warnings, values: st.values, free: st.free, spec: next },
          images: png ? [png] : [],
        };
      }
      const json = toSave(project, sent, old);
      let saved;
      try { saved = await store.save(pid, json, row.revision); }
      catch (e) { throw await dbProblem(e, pid); }
      return result('Changed', row.name, pid, { revision: saved.revision, data: json }, report, project, preview, notes);
    },

    async check_sketch({ spec, id, values, sweep, points = [], render, dimensions = false }) {
      if ((spec == null) === (id == null)) throw new ToolProblem('Give either "spec" (a draft) or "id" (a saved sketch).');
      let title = 'Draft', images = null, source = spec;
      if (id != null) {
        const pid = idOf(id);
        let row;
        try { row = await store.load(pid); } catch { throw new ToolProblem('No sketch with this id that the user can see.'); }
        title = row.name; images = row.data?.images || null;
        const r = readSpec(Project.fromJSON(row.data));
        if (!r.lossless) throw new ToolProblem(`This sketch holds things the sketch format can't carry (${r.unsupported.join(', ')}).`);
        source = r.spec;
      }
      let built;
      try { built = await build(source, title, images); }
      catch (e) {
        if (e instanceof ToolProblem) return { text: `Not buildable:\n${e.message}`, data: { ok: false, problems: e.message.split('\n- ').slice(1) } };
        throw e;
      }
      const { project, report, point } = built;
      const where = () => {
        const out = {};
        for (const n of points) { const p = point(n); out[n] = p ? [Math.round(p.x * 1e4) / 1e4 || 0, Math.round(p.y * 1e4) / 1e4 || 0] : null; /* || 0: no -0 */ }
        return out;
      };
      const unknown = points.filter(n => !point(n));
      const lines = [summary(report)], data = { ok: true, state: report.state, dof: report.dof, warnings: report.warnings };
      if (unknown.length) lines.push(`Unknown points (or ends only arcs meet at): ${unknown.join(', ')}.`);
      const nameOf = (id) => project.names?.[id] || id;
      if (values && Object.keys(values).length) {
        // reached step by step from the values the sketch was built at (as a slider would)
        const r = moveVariables(project, values);
        if (r.problems.length && r.reached === 0 && !r.ok && /no variable|needs a number/.test(r.problems.join(' '))) throw new ToolProblem(`values: ${r.problems.join('; ')}.`);
        data.at = { values, ok: r.ok, ...(r.ok ? { points: where() } : { reached: r.reached, problems: r.problems }) };
        lines.push(r.ok ? `At ${JSON.stringify(values)}: solved (reached continuously from the values it was built at).`
          : `At ${JSON.stringify(values)}: can't be reached${r.problems.length ? ` (${r.problems.join('; ')})` : ` (stops ${Math.round(r.reached * 100)}% of the way)`}; the picture and positions are the last that solve.`);
        if (!r.ok) data.at.points = where();
      }
      const st = stateOf(project.toJSON());
      data.values = st.values; data.free = st.free;
      if (Object.keys(st.values).length) lines.push(`Values: ${JSON.stringify(st.values)}`);
      if (st.free.length) lines.push(`Still free to move: ${st.free.join(', ')}`);
      if (points.length) { data.points = where(); lines.push(`Points: ${JSON.stringify(data.points)}`); }
      if (sweep) {
        const steps = Math.min(200, Math.max(1, Math.round(sweep.steps ?? 20)));
        const rows = [];
        const r = sweepVariable(project, { variable: sweep.variable, from: sweep.from, to: sweep.to, steps }, (v) => rows.push({ [sweep.variable]: Math.round(v * 1e4) / 1e4, ...where() }));
        if (r.problem) throw new ToolProblem(`sweep: ${r.problem}.`);
        const jumps = (r.jumps || []).map(j => ({ from: Math.round(j.from * 1e4) / 1e4, to: Math.round(j.to * 1e4) / 1e4, kind: j.points.some(p => p.turned_back) ? 'turns back' : 'jump', points: j.points.map(p => ({ point: nameOf(p.id), moved: p.moved })) }));
        data.sweep = { ok: r.ok, failed_at: r.failedAt, jumps, steps: rows };
        lines.push(r.ok ? `Sweep ${sweep.variable} ${sweep.from} → ${sweep.to}: solves all the way (${rows.length} steps, solved continuously).`
          : `Sweep ${sweep.variable} ${sweep.from} → ${sweep.to}: can't be solved past ${sweep.variable} = ${Math.round(r.failedAt * 1e4) / 1e4}${rows.length ? ` (fine up to ${Object.values(rows[rows.length - 1])[0]})` : ''}.`);
        for (const j of jumps) lines.push(`Warning: between ${sweep.variable} = ${j.from} and ${j.to}, ${j.kind === 'jump' ? 'points jump' : 'points suddenly go back the way they came (a switch to another configuration?)'}: ${j.points.map(p => `${p.point} (${p.moved})`).join(', ')}.`);
        if (points.length) lines.push(JSON.stringify(rows));
      }
      const pics = [];
      if (render === true) { const png = await picture(project, { dimensions }); if (png) pics.push(png); }
      else if (Array.isArray(render) && render.length) {
        const variable = sweep?.variable ?? Object.keys(values || {})[0] ?? project.variables?.[0]?.name;
        if (!variable) throw new ToolProblem('render: a list of values needs a variable (from "sweep" or "values").');
        const snap = snapshotSketch(project);
        for (const v of render.slice(0, 4)) {
          const r = moveVariables(project, { [variable]: v });            // continuously from where it is
          if (!r.ok) lines.push(`${variable} = ${v}: can't be reached; the picture shows the last position that solves.`);
          const png = await picture(project, { dimensions }); if (png) pics.push(png);
          restoreSketch(project, snap);
        }
        lines.push(`Pictures at ${variable} = ${render.slice(0, 4).join(', ')}.`);
      }
      return { text: lines.join('\n'), data, images: pics };
    },

    async get_sketch({ id }) {
      const pid = idOf(id);
      let row;
      try { row = await store.load(pid); } catch { throw new ToolProblem('No sketch with this id that the user can see.'); }
      const project = Project.fromJSON(row.data);
      const { spec, lossless, unsupported, exact } = readSpec(project);
      const st = stateOf(row.data);
      const own = !row.owner_id || !store.userId || row.owner_id === store.userId;
      const notes = [];
      if (!own) notes.push('This is someone else\'s public sketch: it can be read, not changed.');
      if (!exact) notes.push('It was changed in OnSketch since it was last sent: the spec is worked out from the drawing (names kept).');
      if (!lossless) notes.push(`It also holds ${unsupported.join(', ')}, which the format leaves out: it can't be changed with update_sketch or edit_sketch.`);
      const data = { id: pid, title: row.name, description: row.description ?? null, visibility: row.visibility, revision: row.revision, updated_at: row.updated_at ?? null, url: link(pid), editable: own && lossless, exact, state: st.state, dof: st.dof, values: st.values, free: st.free, spec };
      return {
        text: `"${row.name}" (revision ${row.revision}, ${row.visibility}): ${link(pid)}\n${notes.join('\n')}${notes.length ? '\n' : ''}State: ${st.state}, ${st.dof} degrees of freedom${st.free.length ? `; still free: ${st.free.join(', ')}` : ''}.\nValues: ${JSON.stringify(st.values)}\n${JSON.stringify(spec)}`,
        data,
      };
    },

    async export_sketch({ id, format = 'png', dimensions = false, width = 1000 }) {
      const pid = idOf(id);
      if (!['png', 'svg', 'dxf'].includes(format)) throw new ToolProblem('"format" is "png", "svg" or "dxf".');
      let row;
      try { row = await store.load(pid); } catch { throw new ToolProblem('No sketch with this id that the user can see.'); }
      const project = Project.fromJSON(row.data);
      project.name = row.name || project.name;
      if (format === 'dxf') {
        const { text, count } = toDXF(project);
        return { text, data: { id: pid, format, shapes: count, url: link(pid), dxf: text } };
      }
      const w = Math.max(300, Math.min(2000, Math.round(width) || 1000));
      const svg = sketchSVG(project, { dimensions: !!dimensions });
      if (!svg) throw new ToolProblem('This sketch is empty: nothing to export.');
      const png = await picture(project, { dimensions: !!dimensions, width: w });
      if (format === 'png') {
        if (!png) return { text: `No picture renderer here; the SVG follows.\n${svg}`, data: { id: pid, format: 'svg', url: link(pid), svg } };
        return { text: `"${row.name}" as a picture (${w} px wide): ${link(pid)}`, data: { id: pid, format, url: link(pid) }, images: [png] };
      }
      return { text: svg, data: { id: pid, format, url: link(pid), svg }, images: png ? [png] : [] };
    },

    async list_sketches() {
      const rows = await store.list();
      const items = rows.map(r => ({ id: r.id, title: r.name, visibility: r.visibility, updated_at: r.updated_at, url: link(r.id) }));
      return {
        text: items.length ? items.map(i => `- ${i.title} (${i.visibility}, changed ${i.updated_at}): ${i.url}  [id ${i.id}]`).join('\n') : 'The user has no sketches yet.',
        data: { sketches: items },
      };
    },
  };
}

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });

/**
 * One JSON-RPC message → its answer, or null for a notification.
 * `tools` comes from createTools (null when the caller isn't signed in:
 * index.ts answers 401 before that, so this is only a safeguard).
 */
export async function handleMessage(msg, tools, { log = () => {} } = {}) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return rpcError(msg?.id, -32600, 'Invalid request');
  }
  const { id, method, params = {} } = msg;
  const isNotification = id === undefined;
  if (isNotification) return null;            // notifications/initialized, cancelled…: nothing to answer
  switch (method) {
    case 'initialize': {
      const asked = params.protocolVersion;
      return rpcResult(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping': return rpcResult(id, {});
    case 'tools/list': return rpcResult(id, { tools: TOOLS });
    case 'tools/call': {
      const name = params.name;
      if (!TOOLS.some(t => t.name === name)) return rpcError(id, -32602, `Unknown tool: ${name}`);
      if (!tools) return rpcError(id, -32001, 'Sign in to OnSketch first.');
      try {
        const out = await tools[name](params.arguments || {});
        const pictures = (out.images || []).map(png => ({ type: 'image', data: base64(png), mimeType: 'image/png' }));
        return rpcResult(id, { content: [{ type: 'text', text: out.text }, ...pictures], structuredContent: out.data, isError: false });
      } catch (e) {
        if (e instanceof ToolProblem) return rpcResult(id, { content: [{ type: 'text', text: e.message }], isError: true });
        log('tool failed', name, e);
        return rpcResult(id, { content: [{ type: 'text', text: 'OnSketch had a problem saving or reading the sketch. Try again in a moment.' }], isError: true });
      }
    }
    default: return rpcError(id, -32601, `Method not found: ${method}`);
  }
}
