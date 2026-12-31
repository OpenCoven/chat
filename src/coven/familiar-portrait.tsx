import type { ReactNode } from 'react';
import { FamiliarAvatar } from './familiar-avatar';
import './familiar-portrait.css';

export function FamiliarPortrait({
  name,
  emblemUrl,
  avatarUrl,
  children,
}: Readonly<{
  name: string;
  emblemUrl?: string | undefined;
  avatarUrl?: string | undefined;
  children: ReactNode;
}>) {
  return (
    <div className="familiar-portrait familiar-portrait--overview">
      <FamiliarAvatar name={name} emblemUrl={emblemUrl} avatarUrl={avatarUrl} size={128} />
      <div className="familiar-portrait-window">{children}</div>
      <span className="familiar-portrait-name" title={name}>
        <bdi>{name}</bdi>
      </span>
    </div>
  );
}
