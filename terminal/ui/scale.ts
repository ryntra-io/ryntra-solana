/**
 * The frame's scale where an element stands. A bigger screen draws the whole terminal bigger — `--scale`, the frame's zoom (shell.module.css). What
 * the browser reports in the window's pixels — a box (`getBoundingClientRect`), a pointer (`clientX`), the window
 * (`innerWidth`) — is that many times a length the page writes or reads in its own: `style.top`, `scrollLeft`,
 * `offsetHeight`, `clientWidth`. Divide a window's length by it before it meets a page's own. 1 on a laptop, a desk and
 * every phone; 1 too inside a price chart, which draws in the window's own pixels (chart.module.css).
 */
export function scaleOf(el: Element | null | undefined): number {
  if (!el) return 1;
  const zoom = (el as Element & { currentCSSZoom?: number }).currentCSSZoom;
  if (typeof zoom === 'number' && Number.isFinite(zoom) && zoom > 0) return zoom;
  // A browser that does not say it: the frame's own step, which every part of the frame inherits.
  const said = Number.parseFloat(getComputedStyle(el).getPropertyValue('--scale'));
  return Number.isFinite(said) && said > 0 ? said : 1;
}
