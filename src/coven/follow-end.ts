import { clampScrollTop, NEAR_BOTTOM_PX, scrollLimit } from './reading-anchor';

/**
 * Decides whether the message list follows its end (#1131).
 *
 * The browser reports a scroll late, and moves the list by itself when the list
 * or what's in it changes height. So distance from the end says nothing about
 * who moved it. This remembers where the list was last left and how far it
 * could scroll then, and takes only what neither explains as the reader.
 */
export class EndFollower {
  following = true;
  private top = 0;
  private max = 0;
  private content = 0;
  /** How far the list has gone down without reaching the end. */
  private down = 0;
  private fresh = false;
  /** Where Chat last put the list, until something else moves it. */
  private put: number | null = null;

  /** Follow what's about to be shown, wherever that leaves the list. */
  restart() {
    this.following = true;
    this.fresh = true;
    this.down = 0;
    this.put = null;
  }

  /**
   * Resumes following from the current end of the same list without leaving
   * `fresh` armed, so an immediate upward scroll before the next frame is
   * never swallowed as part of the reset.
   */
  followFrom(list: HTMLElement) {
    this.restart();
    this.moveTo(list, scrollLimit(list));
  }

  /** Reads where the list is now. Call it before moving the list. */
  look(list: HTMLElement) {
    const max = scrollLimit(list);
    if (Math.abs(list.scrollTop - this.top) >= 1) this.put = null;
    // Past either end, as in a bounce, is still the end.
    const top = clampScrollTop(list.scrollTop, max);
    // Less to scroll through takes the list up with it. So does a taller list,
    // even if more text has arrived since and hides that it happened.
    const shorter = max < this.max;
    const highest = Math.min(this.top, max);
    const lowest = Math.min(highest, this.content - list.clientHeight);
    const away = max - top;
    const wasAway = this.max - this.top;
    if (this.fresh) {
      this.record(list);
      return { following: true, far: false };
    }
    // Heights are whole pixels but positions may not be, so allow for that.
    if (top < lowest - (lowest < this.top ? 1 : 0.5)) this.following = shorter && away <= 1;
    else if (top > highest + 0.5) {
      this.down += top - highest;
      // The browser moves the list down with content added above the reader. That
      // gets no nearer the end, so it isn't the reader coming back.
      if (away <= NEAR_BOTTOM_PX) this.following ||= away < wasAway - 0.5;
      // Momentum can carry the list a little further just as a long block arrives.
      else if (this.down > NEAR_BOTTOM_PX) this.following = false;
    } else if (shorter && away <= 1) this.following = true;
    if (away <= NEAR_BOTTOM_PX) this.down = 0;
    this.record(list);
    return { following: this.following, far: away > NEAR_BOTTOM_PX };
  }

  /** Moves the list and remembers that Chat did it. */
  moveTo(list: HTMLElement, top: number) {
    const to = clampScrollTop(top, scrollLimit(list));
    // In WebKit, setting the position cancels a wheel scroll it hasn't applied
    // yet. With every word of a reply doing that, the reader couldn't get away.
    if (this.put !== to || Math.abs(list.scrollTop - this.top) >= 1) list.scrollTop = top;
    this.down = 0;
    this.record(list);
    this.put = to;
  }

  /** Takes the list as it is, when Chat moved it some other way. */
  record(list: HTMLElement) {
    this.fresh = false;
    this.max = scrollLimit(list);
    this.content = list.scrollHeight;
    this.top = clampScrollTop(list.scrollTop, this.max);
  }
}
