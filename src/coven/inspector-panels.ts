import { latePanel } from './late-panel';
import * as urls from './panel-urls';

// Keep the literal first import for Vite's normal dependency handling. A failed
// module stays in the document's module map. Give only the same built asset a
// fresh identity, bounded by latePanel. Its imports are already part of startup.
function panelModule<T>(first: () => Promise<T>, url: (typeof urls)[keyof typeof urls]) {
  return (attempt: number): Promise<T> =>
    attempt === 0 ? first() : import(/* @vite-ignore */ `${url}?panelRetry=${attempt}`);
}

const recall = panelModule(() => import('./recall'), urls.recall);
const missions = panelModule(() => import('./mission-panel'), urls.missions);
const handoffs = panelModule(() => import('./handoff-panel'), urls.handoffs);

export const LateRecall = latePanel(async (attempt) => (await recall(attempt)).Recall);
export const LateMissionPanel = latePanel(
  async (attempt) => (await missions(attempt)).MissionPanel,
);
export const LateHandoffPanel = latePanel(
  async (attempt) => (await handoffs(attempt)).HandoffPanel,
);
