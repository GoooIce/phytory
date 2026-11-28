/** Native scrollIntoView also scrolls overflow:hidden ancestors such as
 * wb-main. Move only this reader's viewport; focus is handled separately. */
export function scrollWithinCanvasReader(target: HTMLElement | SVGElement, root: HTMLElement, block: 'start' | 'center') {
  let container = root.closest<HTMLElement>('.wb-inspector-body, .wb-canvas-execution');
  if (!container) {
    for (let parent: HTMLElement | null = root; parent; parent = parent.parentElement) {
      if (parent.matches('.wb-main, body, html')) break;
      if (/(auto|scroll|overlay)/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) {
        container = parent;
        break;
      }
    }
  }
  if (!container || !container.contains(target)) return;
  const viewport = container.getBoundingClientRect();
  const rect = target.getBoundingClientRect();
  const offset = rect.top - viewport.top - container.clientTop
    - (block === 'center' ? (container.clientHeight - rect.height) / 2 : 0);
  container.scrollTop += offset;
}
