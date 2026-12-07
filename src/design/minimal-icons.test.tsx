import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ICON_NAMES, Icon, type IconName } from './minimal-icons';

/**
 * The glyphs the Familiars Redesign v2 surface added to the shared set.
 *
 * Each is drawn by hand, so the check is that every name resolves to a
 * decorative SVG with some geometry in it; a typo in the union would fail
 * the typecheck, an empty glyph would fail here.
 */
const ADDED: readonly IconName[] = [
  'arrow-clockwise',
  'caret-right',
  'chats-circle',
  'check',
  'clock-counter-clockwise',
  'dots-three',
  'hourglass',
  'image',
  'list-checks',
  'paper-plane-right',
  'paperclip',
  'seal-check',
  'timer',
  'wrench',
];

describe('Icon', () => {
  it.each(ADDED)('draws %s as a hidden SVG with geometry', (name) => {
    const { container } = render(<Icon name={name} size={14} />);
    const svg = container.querySelector('svg');

    expect(svg).not.toBeNull();
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('width', '14');
    expect(svg?.querySelectorAll('path, circle, rect').length).toBeGreaterThan(0);
  });
});

describe('Icon (official Phosphor kit)', () => {
  it.each(ICON_NAMES)('renders %s as a hidden svg.mm-icon tagged with its name', (name) => {
    const { container } = render(<Icon name={name} size={16} />);
    const svg = container.querySelector('svg.mm-icon');

    expect(svg).not.toBeNull();
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('focusable', 'false');
    expect(svg).toHaveAttribute('data-icon', name);
    expect(svg?.querySelectorAll('path, circle, rect, line, polyline').length).toBeGreaterThan(0);
  });

  it('sets width and height from size', () => {
    const { container } = render(<Icon name="plus" size={21} />);
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('width', '21');
    expect(svg).toHaveAttribute('height', '21');
  });

  it('draws filled names in a different weight than the light default', () => {
    const light = render(<Icon name="check" size={16} />).container.innerHTML;
    const fillName = render(<Icon name="check-circle-fill" size={16} />).container.querySelector(
      'svg',
    );
    expect(fillName).toHaveAttribute('data-icon', 'check-circle-fill');
    expect(fillName?.getAttribute('fill')).toBe('currentColor');
    expect(light).toContain('data-icon="check"');
  });
});
