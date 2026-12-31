import { type CSSProperties, memo, useState } from 'react';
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
          {name[0] ?? '?'}
        </span>
      )}
    </span>
  );
});
