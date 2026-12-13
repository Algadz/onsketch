import { EPS, clamp } from '../core/math.js';

/* =============== 6. VIEW / RENDERER ===========================
   zoom = screen px per drawing unit. Its range is wide so any document
   unit works: a part in mm (a few px per mm) as well as the Moon's orbit
   in km (a thousandth of a px per km). */
const ZOOM_MIN = 1e-7, ZOOM_MAX = 1e7;
export class View {
  constructor() { this.zoom=4; this.panX=0; this.panY=0; this.cssW=0; this.cssH=0; }
  worldToScreen(p) {
    return { x: this.cssW/2 + this.panX + p.x*this.zoom,
             y: this.cssH/2 + this.panY - p.y*this.zoom };
  }
  screenToWorld(p) {
    return { x:  (p.x - this.cssW/2 - this.panX)/this.zoom,
             y: -(p.y - this.cssH/2 - this.panY)/this.zoom };
  }
  zoomAt(screenPt, factor) {
    const w = this.screenToWorld(screenPt);
    this.zoom = clamp(this.zoom * factor, ZOOM_MIN, ZOOM_MAX);
    const w2 = this.screenToWorld(screenPt);
    this.panX += (w2.x - w.x) * this.zoom;
    this.panY -= (w2.y - w.y) * this.zoom;
  }
  /** Zooms and pans so `bbox` fills the screen, or `area` of it
   *  ({ x0, y0, x1, y1 } in screen px: the part no window covers). */
  fitTo(bbox, paddingPx = 60, area = null) {
    if (!bbox) return;
    const w = bbox.maxX - bbox.minX, h = bbox.maxY - bbox.minY;
    if (w < EPS && h < EPS) return;
    const a = area || { x0: 0, y0: 0, x1: this.cssW, y1: this.cssH };
    const zx = (a.x1 - a.x0 - paddingPx*2) / Math.max(w, EPS);
    const zy = (a.y1 - a.y0 - paddingPx*2) / Math.max(h, EPS);
    this.zoom = clamp(Math.min(zx, zy), ZOOM_MIN, ZOOM_MAX);
    const cx = (bbox.minX + bbox.maxX)/2, cy = (bbox.minY + bbox.maxY)/2;
    this.panX = (a.x0 + a.x1)/2 - this.cssW/2 - cx * this.zoom;
    this.panY = (a.y0 + a.y1)/2 - this.cssH/2 + cy * this.zoom;
  }
}
