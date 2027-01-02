import { activityTime } from '../relative-time';

/** What the sidebar knows about a familiar. */
export type SidebarFamiliar = Readonly<{
  id: string;
  name: string;
  description?: string | undefined;
  emblemUrl?: string | undefined;
  avatarUrl?: string | undefined;
}>;

/** What the sidebar knows about a familiar's chat. */
export type SidebarChat = Readonly<{
  familiarId?: string;
  updatedAt?: string;
  archived?: boolean;
  preview?: string;
}>;

/** The sidebar filter: name, identity, or purpose, case-insensitively. */
export function matchesFamiliar(
  item: Readonly<{ name: string; id: string; description?: string | undefined }>,
  query: string,
): boolean {
  const needle = query.trim().normalize().toLowerCase();
  if (!needle) return true;
  return [item.name, item.id, item.description ?? ''].some((field) =>
    field.normalize().toLowerCase().includes(needle),
  );
}

/**
 * Each familiar's chat, and the familiars in the order the list shows them:
 * the latest activity first, those without any after that in Coven's order.
 * The first listed chat is a familiar's own, as it is for selection.
 */
export function buildRoster<Familiar extends SidebarFamiliar, Chat extends SidebarChat>(
  familiars: readonly Familiar[],
  chats: readonly Chat[],
  archived: boolean,
): Readonly<{ heads: ReadonlyMap<string, Chat>; listed: readonly Familiar[] }> {
  const heads = new Map<string, Chat>();
  for (const chat of chats) {
    if (chat.familiarId !== undefined && !heads.has(chat.familiarId)) {
      heads.set(chat.familiarId, chat);
    }
  }
  const listed = familiars
    .filter((item) => Boolean(heads.get(item.id)?.archived) === archived)
    .map((item) => ({ item, time: activityTime(heads.get(item.id)?.updatedAt) }))
    .sort((a, b) => b.time - a.time)
    .map(({ item }) => item);
  return { heads, listed };
}
