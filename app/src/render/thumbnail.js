import { THUMB_W as W, THUMB_H as H, exportBounds, paintThumbnail, thumbnailView } from './export.js';
import { View } from './view.js';
import { getTextResolver, setTextResolver } from '../core/strokes.js';
import { projectLookup, resolveFields } from '../core/text-fields.js';

/* =============== PROJECT THUMBNAIL ==============================
   The card picture of a project (My sketches, the library), drawn on an
   off-screen canvas when the editor saves. What it shows and how it is
   framed is shared with the AI connector's thumbnails (render/export.js:
   thumbnailView, paintThumbnail): the drawing as it looks (shapes in ink,
   no constraint colours, construction geometry, point dots, grid,
   dimensions or selection), fitted with a margin, laid out at 320 × 200
   and drawn at 2× so lines stay crisp. Returned as WebP (PNG where WebP
   encoding isn't supported).
   ============================================================ */
export const THUMB_W = W * 2, THUMB_H = H * 2;

/** Bounding box of what a thumbnail shows, in world units, or null. */
export function projectBounds(project) {
  return exportBounds(project, { construction: false, points: false }) || exportBounds(project, { construction: false });
}

/** Renders `project` to a canvas. `fillDisplay` is the editor's
 *  layerId → { painted } map (App.fillDisplay()). */
export function renderThumbnail(project, fillDisplay = new Map(), { width = W, height = H, scale = 2 } = {}) {
  // Text formulas show this project's values (also outside the editor).
  const prevResolver = getTextResolver();
  const lookup = projectLookup(project);
  setTextResolver((t) => resolveFields(t, lookup).text);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const view = thumbnailView(project, width, height) || Object.assign(new View(), { cssW: width, cssH: height });
    paintThumbnail(ctx, view, { project, fillDisplay });
    return canvas;
  } finally { setTextResolver(prevResolver); }
}

/** The thumbnail as an image blob (WebP, else PNG). */
export function thumbnailBlob(project, fillDisplay, opts) {
  const canvas = renderThumbnail(project, fillDisplay, opts);
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b && b.type === 'image/webp') return resolve(b);
      canvas.toBlob((p) => p ? resolve(p) : reject(new Error('could not encode thumbnail')), 'image/png');
    }, 'image/webp', 0.85);
  });
}
