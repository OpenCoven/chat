import { describe, expect, it } from 'vitest';
import { EndFollower } from './follow-end';

/** A list as a browser keeps it: never scrolled past its end. */
function list(content: number, height: number) {
  const box = { content, height, top: 0 };
  const node = {
    get scrollHeight() {
      return Math.max(box.content, box.height);
    },
    get clientHeight() {
      return box.height;
    },
    get scrollTop() {
      box.top = Math.min(box.top, Math.max(0, box.content - box.height));
      return box.top;
    },
    set scrollTop(value: number) {
      box.top = Math.max(0, Math.min(value, box.content - box.height));
    },
  } as HTMLElement;
  return { box, node };
}

function atEnd() {
  const { box, node } = list(1000, 300);
  const follower = new EndFollower();
  follower.moveTo(node, node.scrollHeight);
  return { box, node, follower };
}

describe('following the end of the message list', () => {
  it('keeps following when a scroll is reported after more text arrived', () => {
    const { box, node, follower } = atEnd();
    box.content += 500;
    expect(follower.look(node)).toEqual({ following: true, far: true });
  });

  it('lets go at the first pixel the reader scrolls up, however near the end', () => {
    const { box, node, follower } = atEnd();
    node.scrollTop -= 1;
    expect(follower.look(node).following).toBe(false);
    box.content += 500;
    expect(follower.look(node)).toEqual({ following: false, far: true });
  });

  it.each(['the list gets taller', 'the content gets shorter'])(
    "doesn't take the browser's own move for the reader when %s",
    (change) => {
      const { box, node, follower } = atEnd();
      if (change === 'the list gets taller') box.height += 60;
      else box.content -= 60;
      expect(follower.look(node).following).toBe(true);
      box.content += 500;
      expect(follower.look(node).following).toBe(true);
    },
  );

  it('knows the list was moved up when it got taller and longer before the next look', () => {
    const { box, node, follower } = atEnd();
    box.height += 140;
    expect(node.scrollTop).toBe(560);
    box.content += 460;
    expect(follower.look(node).following).toBe(true);
  });

  it('keeps following when the list got taller and longer at once', () => {
    const { box, node, follower } = atEnd();
    box.height += 140;
    box.content += 460;
    expect(node.scrollTop).toBe(700);
    expect(follower.look(node).following).toBe(true);
  });

  it('sees the reader scroll up while the list gets taller', () => {
    const { box, node, follower } = atEnd();
    box.height += 60;
    node.scrollTop -= 40;
    expect(follower.look(node).following).toBe(false);
  });

  it('follows again only near the end', () => {
    const { node, follower } = atEnd();
    node.scrollTop = 100;
    expect(follower.look(node)).toEqual({ following: false, far: true });
    node.scrollTop = 400;
    expect(follower.look(node)).toEqual({ following: false, far: true });
    node.scrollTop = 640;
    expect(follower.look(node)).toEqual({ following: true, far: false });
  });

  it('keeps following when momentum carries the list on as a long block arrives', () => {
    const { box, node, follower } = atEnd();
    box.content += 500;
    node.scrollTop += 12;
    expect(follower.look(node)).toEqual({ following: true, far: true });
  });

  it('lets go when the reader scrolls well down but the end is still far away', () => {
    const { box, node, follower } = atEnd();
    box.content += 500;
    node.scrollTop += 100;
    expect(follower.look(node)).toEqual({ following: false, far: true });
  });

  it('lets go when the reader scrolls well down in small steps', () => {
    const { box, node, follower } = atEnd();
    box.content += 1500;
    for (let step = 0; step < 3; step++) {
      node.scrollTop += 40;
      follower.look(node);
    }
    expect(follower.following).toBe(false);
  });

  it("doesn't take the list moving with new content above for the reader coming back", () => {
    const { box, node, follower } = atEnd();
    node.scrollTop -= 40;
    follower.look(node);
    box.content += 30;
    node.scrollTop += 30;
    expect(follower.look(node).following).toBe(false);
    node.scrollTop += 20;
    expect(follower.look(node).following).toBe(true);
  });

  it.each([5, 300])(
    "doesn't pull down a reader %i pixels up when lines above and new text arrive together",
    (up) => {
      const { box, node, follower } = atEnd();
      node.scrollTop -= up;
      follower.look(node);
      // The browser keeps the same lines in view while the list grows both ways.
      box.content += 900;
      node.scrollTop += 500;
      expect(follower.look(node).following).toBe(false);
    },
  );

  it('starts again wherever a new chat leaves the list', () => {
    const { box, node, follower } = atEnd();
    node.scrollTop = 100;
    follower.look(node);
    follower.restart();
    box.content = 5000;
    expect(follower.look(node).following).toBe(true);
    node.scrollTop -= 50;
    expect(follower.look(node).following).toBe(false);
  });

  it("doesn't touch a list already at its end, so a scroll under way isn't cancelled", () => {
    const { box, node, follower } = atEnd();
    let moves = 0;
    const watched = Object.create(node, {
      scrollTop: {
        // A browser's end can be a fraction past the whole-pixel heights.
        get: () => node.scrollTop + 0.4,
        set: (value: number) => {
          moves += 1;
          node.scrollTop = value;
        },
      },
    }) as HTMLElement;
    follower.moveTo(watched, watched.scrollHeight);
    expect(moves).toBe(0);
    box.content += 40;
    follower.moveTo(watched, watched.scrollHeight);
    expect(moves).toBe(1);
    expect(node.scrollTop).toBe(740);
  });

  it('jumps to the end however slowly the reader drifted away from it', () => {
    const { node, follower } = atEnd();
    for (let step = 0; step < 100; step++) {
      node.scrollTop -= 0.9;
      follower.look(node);
    }
    follower.restart();
    follower.moveTo(node, node.scrollHeight);
    expect(node.scrollTop).toBe(700);
  });

  // Both from #1133.
  it('keeps following when a tall card takes room from the list', () => {
    const { box, node, follower } = atEnd();
    box.height -= 120;
    expect(follower.look(node)).toEqual({ following: true, far: true });
  });

  it('keeps following a new chat that is shown from its top', () => {
    const { box, node, follower } = atEnd();
    node.scrollTop = 100;
    follower.look(node);
    follower.restart();
    box.content = 600;
    follower.look(node);
    follower.moveTo(node, 0);
    expect(follower.look(node)).toEqual({ following: true, far: true });
  });

  it('ignores a bounce past either end', () => {
    const { node, follower } = atEnd();
    const bounced = Object.create(node, { scrollTop: { value: 730 } }) as HTMLElement;
    expect(follower.look(bounced).following).toBe(true);
    expect(follower.look(node).following).toBe(true);
  });

  it('resumes from a nudge with followFrom without swallowing an immediate upward scroll', () => {
    const { box, node, follower } = atEnd();
    node.scrollTop -= 10;
    expect(follower.look(node).following).toBe(false);

    follower.followFrom(node);
    expect(node.scrollTop).toBe(700);
    expect(follower.following).toBe(true);

    // Reader immediately scrolls up before any scroll event or new content lands.
    node.scrollTop = 240;
    box.content += 400;
    expect(follower.look(node)).toEqual({ following: false, far: true });
  });

  it('stops following when the reader scrolls up in the same frame new content arrives', () => {
    const { box, node, follower } = atEnd();
    node.scrollTop = 180;
    box.content += 350;
    expect(follower.look(node)).toEqual({ following: false, far: true });
  });
});
