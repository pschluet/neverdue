/** Room kept clear at the bottom of the viewport for the floating tab bar. */
const BOTTOM_RESERVE = 110;
export const MAX_LIST_HEIGHT = 280;

/** Whether a list of `count` rows should open above `el` because it won't fit below. */
export function opensAbove(el: HTMLElement | null, count: number): boolean {
  const rect = el?.getBoundingClientRect();
  if (!rect) return false;
  const wanted = Math.min(MAX_LIST_HEIGHT, count * 44 + 12);
  const below = window.innerHeight - BOTTOM_RESERVE - rect.bottom;
  return below < wanted && rect.top > below;
}
