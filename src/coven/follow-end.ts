/** This close to the end, scrolling down counts as reaching it. */
const NEAR = 80;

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
  private fresh = false;

  /** Follow what's about to be shown, wherever that leaves the list. */
  restart() {
    this.following = true;
    this.fresh = true;
  }

  /** Reads where the list is now. Call it before moving the list. */
  look(list: HTMLElement) {
    const max = limit(list);
    // Past either end, as in a bounce, is still the end.
    const top = Math.min(Math.max(list.scrollTop, 0), max);
    // Less to scroll through takes the list up with it. So does a taller list,
    // even if more text has arrived since and hides that it happened.
    const shorter = max < this.max;
    const highest = Math.min(this.top, max);
    const lowest = Math.min(highest, this.content - list.clientHeight);
    const away = max - top;
    if (this.fresh) {
      this.record(list);
      return { following: true, far: false };
    }
    // Heights are whole pixels but positions may not be, so allow for that.
    if (top < lowest - (lowest < this.top ? 1 : 0.5)) this.following = shorter && away <= 1;
    else if (top > highest + 0.5) {
      if (away <= NEAR) this.following = true;
      // Momentum can carry the list a little further just as a long block arrives.
      else if (top - highest > NEAR) this.following = false;
    } else if (shorter && away <= 1) this.following = true;
    this.record(list);
    return { following: this.following, far: away > NEAR };
  }

  /** Moves the list and remembers that Chat did it. */
  moveTo(list: HTMLElement, top: number) {
    list.scrollTop = top;
    this.record(list);
  }

  /** Takes the list as it is, when Chat moved it some other way. */
  record(list: HTMLElement) {
    this.fresh = false;
    this.max = limit(list);
    this.content = list.scrollHeight;
    this.top = Math.min(Math.max(list.scrollTop, 0), this.max);
  }
}

const limit = (list: HTMLElement) => Math.max(0, list.scrollHeight - list.clientHeight);
