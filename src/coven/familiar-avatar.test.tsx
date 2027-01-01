import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FamiliarAvatar } from './familiar-avatar';

const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';

describe('FamiliarAvatar', () => {
  it('renders the supplied PNG at the demo size with its accent ring', () => {
    render(<FamiliarAvatar name="Astra" avatarUrl={png} size={28} ring />);
    const image = screen.getByRole('img', { name: 'Astra avatar' });
    expect(image).toHaveAttribute('src', png);
    expect(image.closest('.fr-avatar--ring')).toHaveStyle('--size: 28px');
  });

  it('uses an accessible initial when the native avatar is missing', () => {
    render(<FamiliarAvatar name="Kitty" size={22} />);
    expect(screen.getByRole('img', { name: 'Kitty avatar (initial)' })).toHaveTextContent('K');
  });

  it('falls back on image failure and recovers when the supplied URL changes', () => {
    const view = render(<FamiliarAvatar name="Astra" avatarUrl={png} size={36} ring />);
    fireEvent.error(screen.getByRole('img', { name: 'Astra avatar' }));
    expect(screen.getByRole('img', { name: 'Astra avatar (initial)' })).toHaveTextContent('A');
    view.rerender(
      <FamiliarAvatar name="Echo" avatarUrl="data:image/png;base64,YWJj" size={36} ring />,
    );
    expect(screen.getByRole('img', { name: 'Echo avatar' })).toHaveAttribute(
      'src',
      'data:image/png;base64,YWJj',
    );
  });

  it('shows the Order emblem first, then the portrait, then the initial', () => {
    const emblem = '/familiar-orders/builder.webp';
    render(<FamiliarAvatar name="Cody" emblemUrl={emblem} avatarUrl={png} size={24} />);
    const image = () => screen.getByRole('img', { name: 'Cody avatar' });
    expect(image()).toHaveAttribute('src', emblem);
    fireEvent.error(image());
    expect(image()).toHaveAttribute('src', png);
    fireEvent.error(image());
    expect(screen.getByRole('img', { name: 'Cody avatar (initial)' })).toHaveTextContent('C');
  });

  it.each(['https://example.com/familiar-orders/muse.webp', '/familiar-orders/../secret.webp'])(
    'ignores an emblem that is not a bundled tile: %s',
    (emblemUrl) => {
      render(<FamiliarAvatar name="Echo" emblemUrl={emblemUrl} avatarUrl={png} size={24} />);
      expect(screen.getByRole('img', { name: 'Echo avatar' })).toHaveAttribute('src', png);
    },
  );

  it.each([
    'file:///private/avatar.png',
    'https://example.com/avatar.png',
    'data:image/svg+xml;base64,PHN2Zy8+',
  ])('does not load non-native PNG sources: %s', (avatarUrl) => {
    const { container } = render(<FamiliarAvatar name="Echo" avatarUrl={avatarUrl} size={24} />);
    expect(container.querySelector('img')).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Echo avatar (initial)' })).toHaveTextContent('E');
  });
});

it.each([
  ['  𐐀lpha', '𐐀'],
  ['E\u0301toile', 'E\u0301'],
  ['👩🏽‍💻 Helper', '👩🏽‍💻'],
  ['  ', '?'],
  ['\u200bAstra', 'A'],
])('keeps the first visible grapheme of %j', (name, initial) => {
  render(<FamiliarAvatar name={name} size={24} />);
  const tile = screen.getByRole('img');
  expect(tile.textContent).toBe(initial);
  expect(tile).toHaveAttribute('aria-label', `${name} avatar (initial)`);
  expect(tile.querySelector('bdi')).toBeTruthy();
});

it('retries a returning source only after that input changes', () => {
  const emblem = '/familiar-orders/muse.webp';
  const tile = (emblemUrl?: string, avatarUrl?: string) => (
    <FamiliarAvatar name="Iris" size={24} emblemUrl={emblemUrl} avatarUrl={avatarUrl} />
  );
  const view = render(tile(emblem, png));
  const image = () => screen.getByRole('img');
  fireEvent.error(image());
  expect(image()).toHaveAttribute('src', png);
  fireEvent.error(image());
  view.rerender(tile(emblem, png));
  expect(image()).toHaveTextContent('I');
  view.rerender(tile(emblem));
  expect(image()).toHaveTextContent('I');
  view.rerender(tile(emblem, png));
  expect(image()).toHaveAttribute('src', png);
  view.rerender(tile(undefined, png));
  view.rerender(tile(emblem, png));
  expect(image()).toHaveAttribute('src', emblem);
});
