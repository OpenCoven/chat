import type { ReactNode } from 'react';
import { FamiliarAvatar } from './familiar-avatar';
import './familiar-portrait.css';

export function FamiliarPortrait({
  name,
  avatarUrl,
  children,
  overview = false,
}: Readonly<{
  name: string;
  avatarUrl?: string | undefined;
  children: ReactNode;
  overview?: boolean;
}>) {
  const Container = overview ? 'div' : 'span';
  return (
    <Container
      className={overview ? 'familiar-portrait familiar-portrait--overview' : 'familiar-portrait'}
    >
      <FamiliarAvatar name={name} avatarUrl={avatarUrl} size={128} />
      <Container className="familiar-portrait-window">{children}</Container>
      <span className="familiar-portrait-name" title={name}>
        <bdi>{name}</bdi>
      </span>
    </Container>
  );
}
