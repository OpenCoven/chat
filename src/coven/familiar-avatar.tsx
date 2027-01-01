import { type CSSProperties, memo, useEffect, useState } from 'react';
import { cx } from '../design/familiars-ui';

export type FamiliarAvatarProps = {
  name: string;
  emblemUrl?: string | undefined;
  avatarUrl?: string | undefined;
  size: 18 | 22 | 24 | 28 | 32 | 36 | 56 | 128;
  ring?: boolean;
};

const EMBLEM = /^\/familiar-orders\/[a-z-]+\.webp$/;
const PORTRAIT = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;

const initials =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : undefined;

function initial(name: string) {
  const visible = name.replace(/^[\s\p{Cc}\p{Cf}]+/u, '');
  return (
    initials?.segment(visible)[Symbol.iterator]().next().value?.segment ??
    visible[Symbol.iterator]().next().value ??
    '?'
  );
}

/** A familiar's Order emblem, else its own portrait, else its initial, as in Cave. */
export const FamiliarAvatar = memo(function FamiliarAvatar({
  name,
  emblemUrl,
  avatarUrl,
  size,
  ring,
}: FamiliarAvatarProps) {
  const [failedEmblem, setFailedEmblem] = useState<string>();
  const [failedPortrait, setFailedPortrait] = useState<string>();
  // A failed source stays suppressed until that input changes. A new
  // portrait must not cause repeated attempts at the same missing emblem.
  useEffect(() => {
    if (failedEmblem && failedEmblem !== emblemUrl) setFailedEmblem(undefined);
  }, [failedEmblem, emblemUrl]);
  useEffect(() => {
    if (failedPortrait && failedPortrait !== avatarUrl) setFailedPortrait(undefined);
  }, [failedPortrait, avatarUrl]);
  const emblem =
    emblemUrl && emblemUrl !== failedEmblem && EMBLEM.test(emblemUrl) ? emblemUrl : undefined;
  const source =
    emblem ??
    (avatarUrl && avatarUrl !== failedPortrait && PORTRAIT.test(avatarUrl) ? avatarUrl : undefined);
  const font = size >= 36 ? 14 : size >= 28 ? 12 : size >= 24 ? 11 : size >= 22 ? 10 : 9;
  return (
    <span
      className={cx('fr-avatar', ring && 'fr-avatar--ring')}
      style={{ '--size': `${size}px`, '--font': `${font}px` } as CSSProperties}
    >
      {source ? (
        <img
          key={source}
          className="coven-avatar-image"
          src={source}
          alt={`${name} avatar`}
          width={size}
          height={size}
          onError={() => (emblem ? setFailedEmblem(emblem) : setFailedPortrait(source))}
        />
      ) : (
        <span role="img" aria-label={`${name} avatar (initial)`}>
          <bdi>{initial(name)}</bdi>
        </span>
      )}
    </span>
  );
});
