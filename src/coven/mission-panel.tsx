import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Field, Select, TextInput } from '../design/controls';
import { Disclosure, FamButton, ThinkingIndicator } from '../design/familiars-ui';
import { CountedField, InspectorNotice, type PillTone, StatusPill } from '../design/inspector';
import { SectionHeading } from '../design/surfaces';
import type { CovenFamiliar } from '../lib/coven-runtime';
import {
  defaultMissions,
  type MissionAnswer,
  type MissionPreparation,
  type MissionReason,
  type MissionScope,
  type MissionState,
  type Missions,
  type MissionView,
} from '../lib/missions';
import { CopyButton } from './copy-button';
import { MissionScopes, PathText, ScopeText } from './mission-scopes';
import { formatAbsoluteTime } from './relative-time';
import './mission-panel.css';

/**
 * The inspector's Missions tab (#155, #967): send one mission that reads only
 * the files and folders the person chose, follow it, and cancel it. Every
 * state shown is Coven's; nothing is inferred or simulated here.
 */

const DEFAULT_TIME_LIMIT = 10;
const TIME_LIMITS = [5, 10, 15, 30, 60] as const;
const STATEMENT_LIMIT = 200;
const PROMPT_LIMIT = 32 * 1024;
/** Each read starts Coven once, so a long list is read a little at a time. */
const READS_AT_ONCE = 2;

const STATE_LABEL: Record<MissionState, string> = {
  queued: 'Waiting to start',
  running: 'Running',
  needs_approval: 'Needs your approval',
  cancelling: 'Stopping',
  reconciling: 'Outcome unknown',
  completed: 'Finished',
  failed: 'Failed',
  cancelled: 'Cancelled',
  rejected: 'Not started',
  revoked: 'Stopped',
  unavailable: 'Couldn’t run',
};

/** The pill's tone repeats the state's words; it never carries meaning alone. */
const STATE_TONE: Record<MissionState, PillTone> = {
  queued: 'neutral',
  running: 'active',
  needs_approval: 'warning',
  cancelling: 'active',
  reconciling: 'warning',
  completed: 'success',
  failed: 'danger',
  cancelled: 'neutral',
  rejected: 'warning',
  revoked: 'warning',
  unavailable: 'warning',
};

/** What a card without Coven's view of the mission is waiting on, in a word or two. */
const UNCHECKED_PILL: [string, PillTone] = ['Can’t check', 'warning'];
const KIND_PILL: Record<string, [string, PillTone]> = {
  checking: ['Checking', 'active'],
  'never-sent': ['Not sent', 'neutral'],
  gone: ['Not found', 'warning'],
  unverified: ['Owner unverified', 'warning'],
  mismatch: ['Other Coven setup', 'warning'],
  unreachable: UNCHECKED_PILL,
};

const LOCAL_OWNER = 'principal:coven-local-owner:';

/** Who owns the mission in words; the exact identifier stays under Technical details. */
/** Who holds a mission, in words; an unknown owner is named exactly. */
function ownerText(principalId: string): string {
  return principalId.startsWith(LOCAL_OWNER) ? 'This computer’s Coven' : principalId;
}

type Ready = Extract<MissionPreparation, { status: 'ready' }>;

/** The format before Coven 0.5.3, which recorded missions but never ran one. */
const OLDER_FORMAT = 'r0-read.1';

/** Why a mission never started, or stopped, and what to do about it. */
function reasonText(view: MissionView, name: string, ready: Ready | undefined): string {
  // Only a mission with no attempt is known to have done nothing. Coven opens
  // the attempt before its last checks, so one it refused to start can count
  // one too: then Chat claims neither.
  const nothing = view.attempts === 0 ? 'Nothing ran. ' : '';
  switch (view.reason as MissionReason) {
    case 'authority_unavailable': {
      if (view.envelopeId === OLDER_FORMAT)
        return `${nothing}The Coven you had then recorded missions but couldn’t run them.`;
      const unexplained = `${nothing}Coven couldn’t start the mission, and didn’t say why.`;
      if (ready?.claudeFound && ready.claudeFound !== ready.claudeNeeded)
        return `${unexplained} It needs Claude Code ${ready.claudeNeeded}, and Chat now finds ${ready.claudeFound}.`;
      return `${unexplained} Check that your saved Anthropic API key is the right one, and reinstall Claude Code${ready ? ` ${ready.claudeNeeded}` : ''} if it came from somewhere else. Coven also won’t start one on a computer where an organization manages Claude Code.`;
    }
    case 'runtime_unavailable':
      return `${nothing}The tool this mission needs isn’t available in Coven.`;
    case 'envelope_unsupported':
      return `${nothing}Coven no longer runs missions this way.`;
    case 'expired_before_dispatch':
      return `${nothing}Coven couldn’t start the mission in time. Send it again.`;
    case 'familiar_revision_stale':
      return `${nothing}${name} changed before the mission started. Send it again to use the current version.`;
    case 'familiar_revision_revoked':
      return view.terminal
        ? `${nothing || 'It had started, so part of it may have run. '}${name}’s current version was withdrawn, so Coven stopped the mission.`
        : `${name}’s current version was withdrawn while the mission ran. Coven asked it to stop, but can’t confirm that it did.`;
    case 'grant_revoked':
      return 'Your permission for this mission was withdrawn, so Coven stopped it.';
    case 'timeout':
      return 'The mission ran out of time.';
    case 'harness_failed':
      return `${name}’s run failed.`;
    case 'ambiguous_execution':
      return `Coven can’t confirm how this mission ended. It may have finished, or stopped partway. ${holdText(name)}`;
  }
}

/** Coven 0.5.3 keeps the project's one place for a mission it can't account for. */
function holdText(name: string): string {
  return `${name} can’t take another mission in this project until Coven settles this one.`;
}

type Unavailable = {
  title: string;
  body: string;
  /** A command the person runs themselves, offered with a Copy button. */
  command?: string;
};

/** Saves the copied key. Coven reads it from the clipboard, so it's never typed or shown. */
const SAVE_KEY = 'pbpaste | coven automations api-key set';

function unavailableNotice(
  preparation: Extract<MissionPreparation, { status: 'unavailable' }>,
  familiar: MissionFamiliar,
  name: string,
): Unavailable {
  switch (preparation.reason) {
    case 'update-coven':
      return {
        title: 'Update Coven to use Missions',
        body: 'Missions need a newer version of Coven. Update Coven, then choose Try again.',
      };
    case 'coven-not-ready':
      return {
        title: 'Coven isn’t ready for missions',
        body: 'Coven isn’t running, or was started before an update, so it can’t take a mission. Start or restart Coven, then choose Try again.',
      };
    case 'no-read-envelope':
      return {
        title: 'This Coven can’t take missions from Chat',
        body: 'This version of Coven doesn’t offer missions that read only the files you choose. Chat sends no other kind. Update Coven, then choose Try again.',
      };
    case 'unsupported-computer':
      return {
        title: 'Missions don’t run on this computer yet',
        body: 'This version of Coven runs missions only on Macs with Apple silicon. If a newer version adds this computer, update Coven, then choose Try again.',
      };
    case 'missing-key':
      return {
        title: 'Save an Anthropic API key to use Missions',
        body: 'Missions use your own API key, and Anthropic bills it. A Claude subscription doesn’t cover them. Copy the key, run this command in a terminal, then choose Try again.',
        command: SAVE_KEY,
      };
    case 'key-unreadable':
      return {
        title: 'Coven couldn’t read your saved API key',
        body: 'Save it again: copy the key, run this command in a terminal, then choose Try again.',
        command: SAVE_KEY,
      };
    case 'familiar-unregistered': {
      const command = `coven familiar-ledger register ${familiar.id}`;
      return {
        title: `${name} isn’t set up for missions`,
        body: `Coven hasn’t registered ${name} for missions. Run this command in a terminal, then choose Try again.`,
        command,
      };
    }
    case 'familiar-inactive':
      return {
        title: `${name}’s current version was withdrawn`,
        body: `Coven won’t take a mission for a withdrawn version. Change ${name}’s role or files, run this command in a terminal to record the new version, then choose Try again.`,
        command: `coven familiar-ledger adopt ${familiar.id}`,
      };
    case 'ledger-unreadable':
      return {
        title: `Chat couldn’t read ${name}’s record`,
        body: `Chat couldn’t read ${name}’s record in Coven. Choose Try again; if it keeps failing, Technical details has Coven’s message.`,
      };
  }
}

/** Why Coven turned a new mission down. A refused one is never started. */
function refusalText(answer: Extract<MissionAnswer, { kind: 'refused' }>, name: string): string {
  switch (answer.code) {
    case 'REVISION_CONFLICT':
      // Coven names the newer version when there is one.
      return answer.currentRevisionId
        ? `${name} changed since you reviewed this mission. Review it again before sending.`
        : `${name}’s current version was withdrawn, so Coven won’t take a mission for ${name}. The mission wasn’t started.`;
    case 'CAPABILITY_UNSUPPORTED':
      return 'Coven changed how missions run since you reviewed this one. Review it again before sending.';
    case 'CONCURRENCY_LIMIT':
      return `Coven still holds an earlier mission for ${name} in this project, so this one wasn’t started. Wait for that one to finish, or choose another project folder.`;
    case 'AUTHORITY_REQUIRED':
      return 'Coven’s setup on this computer changed, so this mission wasn’t started. Choose Review mission to check it again.';
    case 'NOT_FOUND':
      return `Coven doesn’t recognize ${name} or this project any more. The mission wasn’t started. Check both, then review it again.`;
    case 'VALIDATION_FAILED':
      if (answer.message.includes('validUntil'))
        return 'The mission expired before Coven took it, so it wasn’t started. Review it, then send it again.';
      return `Coven didn’t accept the mission, so it wasn’t started. Coven said: ${answer.message || answer.code}`;
    default:
      return `Coven didn’t accept the mission: ${answer.message || answer.code}. It wasn’t started.`;
  }
}

/** Refusals that mean what the person reviewed is out of date. */
const REVIEW_AGAIN: readonly string[] = [
  'REVISION_CONFLICT',
  'CAPABILITY_UNSUPPORTED',
  'AUTHORITY_REQUIRED',
  'NOT_FOUND',
];

/** The revision's position in the familiar's history, shown as its version. */
function version(revisionId: string): string {
  return revisionId.slice(revisionId.lastIndexOf(':') + 1);
}

const count = (n: number) => n.toLocaleString('en-US');

function usageText(view: MissionView): string | undefined {
  const usage = view.result?.usage;
  if (!view.result) return undefined;
  if (usage === null || usage === undefined) return 'Coven reported no usage.';
  const { inputTokens: input, outputTokens: output } = usage;
  const { cacheReadTokens: read, cacheWriteTokens: written } = usage;
  const tokens =
    input !== undefined && output !== undefined
      ? `${count(input)} tokens in, ${count(output)} out`
      : input !== undefined
        ? `${count(input)} tokens in`
        : output !== undefined
          ? `${count(output)} tokens out`
          : '';
  const cache =
    read !== undefined && written !== undefined
      ? `${count(read)} tokens read from cache, ${count(written)} written`
      : read !== undefined
        ? `${count(read)} tokens read from cache`
        : written !== undefined
          ? `${count(written)} tokens written to cache`
          : '';
  const cost = usage.costUsd === undefined ? '' : `$${usage.costUsd.toFixed(4)}`;
  const text = [tokens, cache, cost].filter(Boolean).join(' · ');
  return text || 'Coven reported no usage.';
}

function message(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

/** The latest answer Chat holds for one mission, and whether to keep watching. */
type Tracked = {
  missionId: string;
  answer: MissionAnswer;
  /** Why Chat can't check it now. Until it can, `answer` may be out of date. */
  unchecked?: string;
  /** A rejected watch needs a manual retry, unlike a single unsuccessful read. */
  watchStopped?: boolean;
};

function viewOf(answer: MissionAnswer): MissionView | undefined {
  return answer.kind === 'view' || answer.kind === 'settled' ? answer.mission : undefined;
}

function watching(answer: MissionAnswer): boolean {
  const view = viewOf(answer);
  return (
    answer.kind === 'checking' ||
    answer.kind === 'unreachable' ||
    (view !== undefined && !view.terminal)
  );
}

/** Keeps the newer of two answers: views only move forward. */
function newer(current: MissionAnswer | undefined, next: MissionAnswer): MissionAnswer {
  const shown = current && viewOf(current);
  const incoming = viewOf(next);
  if (shown && incoming && incoming.revision < shown.revision) return current;
  return next;
}

/** The familiar fields a mission needs: its roster id and declared projects. */
type MissionFamiliar = {
  id: CovenFamiliar['id'];
  projectAccess?: CovenFamiliar['projectAccess'] | undefined;
};

type Props = {
  familiar: MissionFamiliar;
  name: string;
  missions?: Missions;
};

export function MissionPanel({ familiar, name, missions = defaultMissions }: Props) {
  const id = useId();
  const familiarId = familiar.id;
  const [preparation, setPreparation] = useState<MissionPreparation>();
  // Raw messages from the readiness check and the mission list. They show only
  // behind "Technical details" in the one error card.
  const [loadError, setLoadError] = useState('');
  const [listError, setListError] = useState('');
  const [tracked, setTracked] = useState<Tracked[]>([]);
  const [statement, setStatement] = useState('');
  const [prompt, setPrompt] = useState('');
  const projects = familiar.projectAccess ?? [];
  const [project, setProject] = useState(projects[0]?.path ?? '');
  const [scopes, setScopes] = useState<MissionScope[]>([]);
  const [timeLimit, setTimeLimit] = useState<number>(DEFAULT_TIME_LIMIT);
  const [reviewing, setReviewing] = useState(false);
  const reviewPanel = useRef<HTMLElement>(null);
  const titleInput = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  // With missions listed, the form folds behind New mission until it's wanted.
  const [composing, setComposing] = useState(false);
  const openForm = useRef(false);
  const moveFocus = useRef(false);
  function changeReview(next: boolean) {
    moveFocus.current = true;
    setReviewing(next);
  }
  useLayoutEffect(() => {
    if (moveFocus.current) {
      moveFocus.current = false;
      (reviewing ? reviewPanel : titleInput).current?.focus();
      // The form was scrolled to its end; the review is read from its start.
      if (reviewing) reviewPanel.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [reviewing]);
  useLayoutEffect(() => {
    if (openForm.current && composing) {
      openForm.current = false;
      titleInput.current?.focus();
    }
  }, [composing]);
  const [sending, setSending] = useState(false);
  // Only a definitive refusal or failed send belongs to the discarded draft.
  // Keep warnings about other cards and uncertain outcomes visible.
  const [notice, setNotice] = useState<string | { draft: string }>('');
  const [attempt, setAttempt] = useState(0);
  // The attempt each load last finished for; behind `attempt` means in flight.
  const [preparedFor, setPreparedFor] = useState(-1);
  const [listedFor, setListedFor] = useState(-1);
  // How many missions Chat has saved, known before Coven answers about each.
  const [saved, setSaved] = useState<number>();
  const intro = useRef<HTMLDivElement>(null);
  /** Somewhere that stays when a card goes. The intro is empty during a review. */
  function keepFocus() {
    (reviewPanel.current ?? intro.current)?.focus();
  }
  // The familiar this panel currently shows. A late answer for another one is
  // dropped (M-11 b).
  const current = useRef(familiarId);
  current.current = familiarId;
  // Each open watch, keyed by mission, with a token for that one watch. A watch
  // the list effect stopped can settle after a retry has followed the same
  // mission again; the token keeps it from removing the newer entry.
  const watched = useRef(new Map<string, symbol>());

  // All cards in this panel depend on the same selected Coven store.
  const ownerGeneration = useRef(0);
  // A late submit, cancel or refresh must not start a watch after teardown.
  // The host replaces any live watch for the same mission, even on a new tab.
  // Keep this separate from the list effect, which also restarts on retry.
  useEffect(() => {
    return () => {
      ownerGeneration.current += 1;
    };
  }, []);
  const pendingReads = useRef(new Set<string>());
  // The saved missions in the host's order. One sent since isn't in it.
  const order = useRef<string[]>([]);
  const record = useCallback(
    (missionId: string, answer: MissionAnswer) => {
      if (answer.kind === 'mismatch') {
        ownerGeneration.current += 1;
        for (const id of watched.current.keys()) void missions.stopWatch(id).catch(() => {});
        watched.current.clear();
        setNotice('');
        setReviewing(false);
        const pending = [...pendingReads.current];
        setTracked((list) => {
          const ids = new Set([...list.map((item) => item.missionId), ...pending]);
          return [...ids].map((id) => ({
            missionId: id,
            answer: { kind: 'mismatch', missionId: id },
          }));
        });
      }
      const view = viewOf(answer);
      if (view && view.familiarId !== current.current) return;
      setTracked((list) => {
        const at = list.findIndex((item) => item.missionId === missionId);
        if (at < 0) {
          // Newest first: a mission just sent leads, and the saved ones keep
          // the host's order whichever is read first.
          const place = (id: string) => order.current.indexOf(id);
          return [{ missionId, answer }, ...list].sort(
            (a, b) => place(a.missionId) - place(b.missionId),
          );
        }
        const next = [...list];
        const shown = list[at]?.answer;
        next[at] =
          answer.kind === 'unreachable' && shown
            ? { missionId, answer: shown, unchecked: answer.message }
            : { missionId, answer: newer(shown, answer) };
        return next;
      });
    },
    [missions],
  );

  const follow = useCallback(
    (missionId: string) => {
      if (watched.current.has(missionId)) return;
      const generation = ownerGeneration.current;
      const token = Symbol(missionId);
      watched.current.set(missionId, token);
      const owner = current.current;
      const active = () =>
        current.current === owner &&
        ownerGeneration.current === generation &&
        watched.current.get(missionId) === token;
      void missions
        .watch(missionId, (answer) => {
          if (active()) record(missionId, answer);
        })
        .catch((reason: unknown) => {
          if (!active()) return;
          const unchecked = message(reason);
          setTracked((list) =>
            list.map((item) =>
              item.missionId === missionId && watching(item.answer)
                ? { ...item, unchecked, watchStopped: true }
                : item,
            ),
          );
        })
        .finally(() => {
          if (watched.current.get(missionId) === token) watched.current.delete(missionId);
        });
    },
    [missions, record],
  );

  // Load what this familiar can do now: again after Try again, or after Coven
  // said the reviewed revision or envelope is out of date.
  // A failed check stays on screen until a retry succeeds, so the error card
  // (and the focus on its Try again) holds through the retry.
  useEffect(() => {
    let alive = true;
    setPreparation(undefined);
    setReviewing(false);
    void missions
      .prepare(familiarId)
      .then((value) => {
        if (!alive) return;
        setPreparation(value);
        setLoadError('');
      })
      .catch((reason: unknown) => {
        if (alive) setLoadError(message(reason));
      })
      .finally(() => {
        if (alive) setPreparedFor(attempt);
      });
    return () => {
      alive = false;
    };
  }, [familiarId, missions, attempt]);

  // Load the missions Chat sent this familiar, and follow the open ones: again
  // after Try again.
  useEffect(() => {
    let alive = true;
    const generation = ownerGeneration.current;
    void missions
      .list(familiarId)
      .then(async (list) => {
        if (alive) {
          setSaved(list.length);
          order.current = list.map((entry) => entry.missionId);
        }
        const waiting = [...list];
        // All of them, so an owner change also covers the ones not read yet.
        if (alive) for (const entry of list) pendingReads.current.add(entry.missionId);
        const failed: unknown[] = [];
        // One mission that can't be read doesn't hide the others.
        const reader = async () => {
          for (;;) {
            const entry = waiting.shift();
            if (!entry || !alive || generation !== ownerGeneration.current) return;
            let answer: MissionAnswer;
            try {
              answer = await missions.get(entry.missionId);
            } catch (reason) {
              failed.push(reason);
              continue;
            } finally {
              if (alive) pendingReads.current.delete(entry.missionId);
            }
            if (!alive || generation !== ownerGeneration.current) return;
            record(entry.missionId, answer);
            if (watching(answer)) follow(entry.missionId);
          }
        };
        await Promise.all(Array.from({ length: READS_AT_ONCE }, reader));
        if (failed.length) throw failed[0];
      })
      .then(() => {
        if (alive && generation === ownerGeneration.current) setListError('');
      })
      .catch((reason: unknown) => {
        if (alive && generation === ownerGeneration.current) setListError(message(reason));
      })
      .finally(() => {
        if (alive) setListedFor(attempt);
      });
    const pending = pendingReads.current;
    const following = watched.current;
    return () => {
      alive = false;
      for (const missionId of following.keys()) void missions.stopWatch(missionId).catch(() => {});
      following.clear();
      pending.clear();
    };
  }, [familiarId, missions, record, follow, attempt]);

  const retrying = preparedFor < attempt || listedFor < attempt;

  function retry() {
    // One retry at a time: a click while both loads are still out does nothing.
    if (retrying) return;
    setNotice('');
    setAttempt((value) => value + 1);
  }

  const ready = preparation?.status === 'ready' ? preparation : undefined;
  const complete =
    statement.trim().length > 0 &&
    [...statement.trim()].length <= STATEMENT_LIMIT &&
    prompt.trim().length > 0 &&
    new TextEncoder().encode(prompt).length <= PROMPT_LIMIT &&
    project.trim().length > 0 &&
    scopes.length > 0;
  // What still stops Review, once the person has started. Limits have counters.
  const missing = [
    statement.trim() ? '' : 'a title',
    prompt.trim() ? '' : `what ${name} should look into`,
    project.trim() ? '' : 'a project folder',
    scopes.length ? '' : 'a file or folder to read',
  ].filter(Boolean);
  const started = statement.length > 0 || prompt.length > 0;
  // Until the first list answers, nobody knows whether this is a first mission.
  const listing = saved === undefined && listedFor < 0;
  const none = !tracked.length && (listedFor >= 0 || !saved);
  const formShown = composing || started || none;

  // State settles a render later, so a second press in the same moment would
  // still see `sending` as false, and a second send is a second mission.
  const sendingNow = useRef(false);
  async function send() {
    if (!ready || sendingNow.current) return;
    sendingNow.current = true;
    setSending(true);
    const generation = ownerGeneration.current;
    setNotice('');
    try {
      const answer = await missions.submit({
        familiarId,
        rootId: ready.rootId,
        revisionId: ready.revisionId,
        envelopeDigest: ready.envelopeDigest,
        projectCwd: project.trim(),
        scopes,
        statement: statement.trim(),
        prompt,
        timeoutMinutes: timeLimit,
      });
      if (current.current !== familiarId || generation !== ownerGeneration.current) return;
      switch (answer.kind) {
        case 'view':
        case 'mismatch':
        case 'checking': {
          const missionId = answer.kind === 'view' ? answer.mission.missionId : answer.missionId;
          record(missionId, answer);
          if (watching(answer)) follow(missionId);
          setReviewing(false);
          setStatement('');
          setPrompt('');
          setScopes([]);
          setComposing(false);
          break;
        }
        case 'refused':
          setNotice({ draft: refusalText(answer, name) });
          setReviewing(false);
          if (REVIEW_AGAIN.includes(answer.code)) setAttempt((value) => value + 1);
          break;
        case 'not-sent':
          setNotice({
            draft: `The mission wasn’t sent, so nothing changed. ${answer.message}`.trim(),
          });
          break;
        default:
          setNotice('Coven answered about a different mission, so Chat ignored the answer.');
      }
    } catch (reason) {
      if (current.current === familiarId && generation === ownerGeneration.current)
        setNotice(message(reason));
    } finally {
      sendingNow.current = false;
      setSending(false);
    }
  }

  async function act(missionId: string, operation: 'cancel' | 'get') {
    const generation = ownerGeneration.current;
    setNotice('');
    try {
      const answer = await missions[operation](missionId);
      if (current.current !== familiarId || generation !== ownerGeneration.current) return;
      switch (answer.kind) {
        case 'refused':
          setNotice(
            operation === 'cancel'
              ? `Coven didn’t accept the cancel, so the mission may still be running. Coven said: ${answer.message || answer.code}`
              : `Coven couldn’t check this mission. Coven said: ${answer.message || answer.code}`,
          );
          return;
        case 'checking':
          // The mission is known; only the cancel is unanswered. The watch
          // asks again with the same key.
          if (operation === 'cancel') {
            setNotice(
              'Coven didn’t confirm the cancel, so the mission may still be running. Chat will keep asking Coven to stop it.',
            );
            follow(missionId);
            return;
          }
          record(missionId, answer);
          follow(missionId);
          return;
        case 'not-sent':
          setNotice(
            'Chat couldn’t reach Coven, so the mission wasn’t cancelled and may still be running. Check that Coven is running, then cancel again.',
          );
          return;
        case 'mismatch':
          record(missionId, answer);
          return;
        default:
          record(missionId, answer);
          if (watching(answer)) follow(missionId);
      }
    } catch (reason) {
      if (current.current === familiarId && generation === ownerGeneration.current)
        setNotice(message(reason));
    }
  }

  function dismiss(missionId: string) {
    setTracked((list) => list.filter((item) => item.missionId !== missionId));
    // The card goes with the button just pressed; keep focus in the panel.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) keepFocus();
    });
  }

  async function remove(missionId: string) {
    const generation = ownerGeneration.current;
    setNotice('');
    try {
      await missions.remove(missionId);
      if (current.current === familiarId && generation === ownerGeneration.current)
        dismiss(missionId);
    } catch (reason) {
      if (current.current === familiarId && generation === ownerGeneration.current)
        setNotice(message(reason));
    }
  }

  return (
    <div className="fr-stack coven-missions">
      {/*
       * What this screen is: the first mission explained, or the list's name and
       * the way to start another. Focus lands here when the error card goes away.
       */}
      <div ref={intro} className="coven-missions-intro" tabIndex={-1}>
        {listing || (reviewing && ready) ? null : none ? (
          <>
            <p className="coven-missions-lead">Ask {name} to look into something in a project.</p>
            <p>
              Choose which files and folders the model can request through Coven. It gets no editing
              or command tools. Anthropic receives the content read and bills your API key.
            </p>
            {/* Before the first mission: how one goes, in three steps. No sample missions. */}
            {ready ? (
              <ol className="coven-missions-steps" aria-label="How a mission works">
                <li>
                  Say what {name} should look into, and choose what {name} may read.
                </li>
                <li>Review the request and allowed paths. Nothing is sent before Send mission.</li>
                <li>
                  Follow the mission below. Chat shows how it ended, but can’t show its report.
                </li>
              </ol>
            ) : null}
          </>
        ) : (
          <SectionHeading
            action={
              ready && !loadError && !formShown ? (
                <FamButton
                  id={`${id}-new`}
                  size="sm"
                  variant="primary"
                  leadingIcon="plus"
                  onClick={() => {
                    openForm.current = true;
                    setComposing(true);
                  }}
                >
                  New mission
                </FamButton>
              ) : null
            }
          >
            {ready && !loadError && formShown ? 'New mission' : 'Missions'}
          </SectionHeading>
        )}
      </div>
      {loadError || listError ? (
        <MissionErrorCard
          heading={
            loadError
              ? 'Missions aren’t available right now'
              : 'Chat couldn’t load earlier missions'
          }
          // The same message from both loads shows once.
          detail={[...new Set([loadError, listError].filter(Boolean))]}
          busy={retrying ? (attempt > 0 ? 'Trying again…' : 'Checking…') : undefined}
          onRetry={retry}
          onFocusLost={keepFocus}
          primary={!!loadError}
        />
      ) : null}
      {ready && !listing && formShown && !loadError ? (
        <ClaudeNotice ready={ready} onRetry={retry} />
      ) : null}
      {loadError ? null : !preparation || (ready && listing) ? (
        <ThinkingIndicator label={`Checking whether Coven can take a mission for ${name}…`} />
      ) : preparation.status === 'unavailable' ? (
        <UnavailableNotice
          notice={unavailableNotice(preparation, familiar, name)}
          detail={preparation.detail}
          onRetry={retry}
        />
      ) : reviewing && ready ? (
        <section
          className="coven-missions-review"
          ref={reviewPanel}
          tabIndex={-1}
          aria-label="Review mission"
        >
          <SectionHeading>Review before sending</SectionHeading>
          {/* What is sent leads: the title, then the instructions as written. */}
          <h3 className="coven-missions-review-title">{statement.trim()}</h3>
          {/* biome-ignore lint/a11y/useSemanticElements: a labelled scroller, not a form fieldset. */}
          <div
            className="coven-missions-review-prompt"
            role="group"
            aria-label="Instructions"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: WebKit can't scroll it by keyboard otherwise.
            tabIndex={0}
          >
            {prompt}
          </div>
          <div className="fr-rows">
            <div className="fr-row">
              <span className="fr-row-label">Familiar</span>
              <span className="fr-row-value">
                {name}, version {version(preparation.revisionId)}
              </span>
            </div>
            <div className="fr-row">
              <span className="fr-row-label">Project</span>
              <code className="fr-row-value coven-row-value--path" title={project.trim()}>
                <PathText path={project.trim()} />
              </code>
            </div>
            <div className="fr-row">
              <span className="fr-row-label">May read</span>
              <ul
                className="fr-row-value coven-missions-scope-list"
                aria-label={`${name} may read`}
              >
                {scopes.map((scope) => (
                  <li key={scope.path}>
                    <ScopeText scope={scope} />
                  </li>
                ))}
              </ul>
            </div>
            <div className="fr-row">
              <span className="fr-row-label">Goes to</span>
              <span className="fr-row-value">
                Anthropic, through Claude Code {ready.claudeNeeded} on this computer. Anthropic
                bills your saved API key.
              </span>
            </div>
            <div className="fr-row">
              <span className="fr-row-label">Time limit</span>
              <span className="fr-row-value">{timeLimit} minutes</span>
            </div>
          </div>
          <InspectorNotice title="Scoped read">
            Claude Code runs under your Mac account. This mission has no OS sandbox for files,
            processes or network access.
          </InspectorNotice>
          <p className="fr-field-hint">
            Chat will show how the mission ended, but can’t show its report.
          </p>
          {/* The exact revision Coven will check, for anyone comparing it with Coven's own record. */}
          <TechnicalDetails
            detail={[
              `Revision ${preparation.revisionId}`,
              `Root ${preparation.rootId}`,
              `Format ${ready.envelopeId}`,
            ]}
          />
          <div className="coven-missions-actions">
            <FamButton size="sm" onClick={() => changeReview(false)} disabled={sending}>
              Edit
            </FamButton>
            <FamButton size="sm" variant="primary" onClick={() => void send()} disabled={sending}>
              {sending ? 'Sending…' : 'Send mission'}
            </FamButton>
          </div>
          {/* After the buttons, so Send is in view when the review opens in a small window. */}
          <p className="fr-field-hint">
            {name} gets tools to read these items and no others, and none to change files or run
            commands. If Coven can’t start the mission, it ends as “Couldn’t run”.
          </p>
        </section>
      ) : formShown ? (
        <form
          className="coven-missions-form"
          aria-label="New mission"
          // Once someone is in the form it stays, whatever the list does meanwhile.
          onFocus={() => setComposing(true)}
          onSubmit={(event) => {
            event.preventDefault();
            if (complete) changeReview(true);
          }}
        >
          <CountedField
            ref={titleInput}
            id={`${id}-statement`}
            label="Title"
            value={statement}
            onChange={setStatement}
            limit={STATEMENT_LIMIT}
            maxLength={STATEMENT_LIMIT * 2}
            placeholder="Why does the build fail?"
          />
          <CountedField
            id={`${id}-prompt`}
            label={`What should ${name} look into?`}
            value={prompt}
            onChange={setPrompt}
            limit={PROMPT_LIMIT}
            unit="bytes"
            multiline
            rows={4}
            placeholder="Read the last CI log and explain why the build fails."
          />
          <Field label="Project folder">
            <TextInput
              mono
              value={project}
              list={projects.length ? `${id}-projects` : undefined}
              placeholder="/path/to/project"
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => {
                setProject(event.target.value);
                // Each path belongs to the project it was chosen in.
                setScopes([]);
              }}
            />
          </Field>
          {projects.length ? (
            <datalist id={`${id}-projects`}>
              {projects.map((item) => (
                <option key={item.path} value={item.path}>
                  {item.name}
                </option>
              ))}
            </datalist>
          ) : null}
          <MissionScopes
            key={project.trim()}
            familiarId={familiarId}
            name={name}
            project={project.trim()}
            scopes={scopes}
            onChange={setScopes}
            missions={missions}
          />
          <Field label="Time limit">
            <Select
              value={timeLimit}
              onChange={(event) => setTimeLimit(Number(event.target.value))}
            >
              {TIME_LIMITS.map((minutes) => (
                <option key={minutes} value={minutes}>
                  {minutes} minutes
                </option>
              ))}
            </Select>
          </Field>
          {started && missing.length ? (
            <small className="fr-field-hint">
              Add {missing.join(' and ')} to review the mission.
            </small>
          ) : null}
          <div className="coven-missions-actions">
            {tracked.length ? (
              <FamButton
                size="sm"
                variant="ghost"
                onClick={() => {
                  setStatement('');
                  setPrompt('');
                  setScopes([]);
                  setProject(projects[0]?.path ?? '');
                  setTimeLimit(DEFAULT_TIME_LIMIT);
                  setNotice((current) => (typeof current === 'string' ? current : ''));
                  setComposing(false);
                  requestAnimationFrame(() => {
                    if (document.activeElement === document.body) {
                      document.getElementById(`${id}-new`)?.focus();
                    }
                  });
                }}
              >
                Cancel
              </FamButton>
            ) : null}
            <FamButton size="sm" variant="primary" type="submit" disabled={!complete}>
              Review mission
            </FamButton>
          </div>
        </form>
      ) : null}
      {notice ? (
        <InspectorNotice
          className="coven-missions-notice"
          tone="warning"
          alert
          title={typeof notice === 'string' ? notice : notice.draft}
        />
      ) : null}
      {tracked.length ? (
        <ul className="coven-missions-list" aria-label="Missions">
          {tracked.map(({ missionId, answer, unchecked, watchStopped }) => (
            <MissionCard
              key={missionId}
              answer={answer}
              watchStopped={watchStopped}
              unchecked={unchecked}
              name={name}
              ready={ready}
              onCancel={() => act(missionId, 'cancel')}
              onCheck={() => act(missionId, 'get')}
              onDismiss={() => dismiss(missionId)}
              onRemove={() => remove(missionId)}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * Says when the Claude Code Chat finds isn't the version Coven runs missions
 * with. Coven looks for its own copy, so this warns and never blocks.
 */
function ClaudeNotice({ ready, onRetry }: { ready: Ready; onRetry: () => void }) {
  const { claudeNeeded: needed, claudeFound: found, claudeInstall: command } = ready;
  if (found === needed) return null;
  if (ready.claudeUnknown)
    return (
      <InspectorNotice
        tone="warning"
        title={`Missions need Claude Code ${needed}`}
        action={
          <FamButton size="sm" onClick={onRetry}>
            Try again
          </FamButton>
        }
      >
        Chat couldn’t tell which version is here, because Claude Code didn’t answer. Choose Try
        again. If that keeps happening, run claude --version in a terminal to see what it says.
      </InspectorNotice>
    );
  return (
    <InspectorNotice
      tone="warning"
      title={`Missions need Claude Code ${needed}`}
      action={
        <FamButton size="sm" onClick={onRetry}>
          Try again
        </FamButton>
      }
    >
      {found
        ? `Chat found ${found}. Coven can’t start a mission with another version. Run this command in a terminal, then choose Try again. It changes the version for everything on this computer that uses Claude Code, and Claude Code may update itself again later.`
        : 'Chat didn’t find Claude Code, so Coven may not be able to start a mission. Run this command in a terminal to install it, then choose Try again.'}
      <span className="coven-missions-command">
        <code>{command}</code>
        <CopyButton text={command} label="Copy command" />
      </span>
    </InspectorNotice>
  );
}

/**
 * The one card for a failed readiness check, a failed mission list, or both.
 * Plain words up top; the raw messages wait behind "Technical details".
 */
function MissionErrorCard({
  heading,
  detail,
  busy,
  onRetry,
  onFocusLost,
  primary,
}: {
  heading: string;
  detail: string[];
  /** Set while a load is still out: the button says so and ignores clicks. */
  busy?: string | undefined;
  onRetry: () => void;
  onFocusLost: () => void;
  /** Nothing else on the panel works until the check does. */
  primary: boolean;
}) {
  const card = useRef<HTMLElement>(null);
  const focusLost = useRef(onFocusLost);
  focusLost.current = onFocusLost;
  // When a retry succeeds the card unmounts under the focused Try again.
  // React runs this cleanup before it removes the card's nodes, so focus can
  // still be seen inside it and moved somewhere that stays.
  useLayoutEffect(() => {
    const node = card.current;
    return () => {
      if (node?.contains(document.activeElement)) focusLost.current();
    };
  }, []);
  return (
    <InspectorNotice
      ref={card}
      tone="danger"
      alert
      className="coven-missions-error"
      title={heading}
      action={
        <FamButton
          size="sm"
          variant={primary ? 'primary' : 'secondary'}
          onClick={onRetry}
          aria-disabled={busy ? true : undefined}
        >
          {busy ?? 'Try again'}
        </FamButton>
      }
      details={<TechnicalDetails detail={detail} />}
    >
      Check that Coven is running, then choose Try again.
    </InspectorNotice>
  );
}

/** Raw messages from Coven, closed by default, under the plain words that explain them. */
function UnavailableNotice({
  notice,
  detail,
  onRetry,
}: {
  notice: Unavailable;
  detail: string;
  onRetry: () => void;
}) {
  return (
    <InspectorNotice
      tone="warning"
      title={notice.title}
      action={
        <FamButton size="sm" variant="primary" onClick={onRetry}>
          Try again
        </FamButton>
      }
      // Last, as in the error card: the plain words and the fix come first.
      details={detail ? <TechnicalDetails detail={[detail]} /> : undefined}
    >
      {notice.body}
      {notice.command ? (
        <span className="coven-missions-command">
          <code>{notice.command}</code>
          <CopyButton text={notice.command} label="Copy command" />
        </span>
      ) : null}
    </InspectorNotice>
  );
}

function TechnicalDetails({ detail }: { detail: string[] }) {
  return (
    <Disclosure label="Technical details">
      <div className="coven-missions-error-raw">
        {detail.map((text) => (
          <pre key={text} className="coven-missions-error-pre">
            {text}
          </pre>
        ))}
        <CopyButton
          text={detail.join('\n\n')}
          label="Copy technical details"
          className="coven-missions-error-copy-button"
        />
      </div>
    </Disclosure>
  );
}

type MissionAction = 'cancel' | 'remove' | 'check';

// Mount this control for one available action only. A live update can replace
// Cancel with Remove while the user is still considering the question.
function MissionConfirmation({
  action,
  name,
  pending,
  onConfirm,
}: {
  action: 'cancel' | 'remove';
  name: string;
  pending: MissionAction | undefined;
  onConfirm: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const confirmId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  // A watch can retire the control under the keyboard. Focus the card before
  // React detaches the control, so the next key cannot activate its replacement.
  useLayoutEffect(() => {
    return () => {
      const actions = (keep.current ?? trigger.current)?.parentElement;
      if (actions?.contains(document.activeElement)) actions.closest('li')?.focus();
    };
  }, []);
  const busy = pending !== undefined;
  const cancel = action === 'cancel';
  useLayoutEffect(() => {
    if (confirming) keep.current?.focus();
    else if (asked.current) trigger.current?.focus();
    asked.current = confirming;
  }, [confirming]);

  if (!confirming) {
    return (
      <div className="coven-missions-actions">
        <FamButton
          ref={trigger}
          size="sm"
          busy={pending === action}
          aria-disabled={busy || undefined}
          onClick={() => {
            if (!busy) setConfirming(true);
          }}
        >
          {cancel ? 'Cancel mission' : 'Remove'}
        </FamButton>
      </div>
    );
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset draws its legend into the rule above it.
    <div className="coven-mission-confirm" role="group" aria-labelledby={confirmId}>
      <strong id={confirmId}>{cancel ? 'Cancel this mission?' : 'Remove this mission?'}</strong>
      <p>
        {cancel
          ? `If it has started, Coven may not be able to confirm that it stopped. ${name} then can’t take another mission in this project until Coven settles this one.`
          : 'Chat forgets it and can’t show it again.'}
      </p>
      <div className="coven-missions-actions">
        <FamButton ref={keep} size="sm" disabled={busy} onClick={() => setConfirming(false)}>
          {cancel ? 'Keep it' : 'Keep'}
        </FamButton>
        <FamButton
          size="sm"
          variant="danger"
          busy={pending === action}
          aria-disabled={busy || undefined}
          onClick={() => {
            if (busy) return;
            if (cancel) setConfirming(false);
            onConfirm();
          }}
        >
          {cancel ? 'Cancel mission' : 'Remove mission'}
        </FamButton>
      </div>
    </div>
  );
}

function MissionCard({
  answer,
  watchStopped,
  unchecked,
  name,
  ready,
  onCancel,
  onCheck,
  onDismiss,
  onRemove,
}: {
  answer: MissionAnswer;
  watchStopped: boolean | undefined;
  unchecked: string | undefined;
  name: string;
  /** What Coven needs to start a mission, to explain one it couldn't. */
  ready: Ready | undefined;
  onCancel: () => Promise<void>;
  onCheck: () => Promise<void>;
  onDismiss: () => void;
  onRemove: () => Promise<void>;
}) {
  const view = viewOf(answer);
  // Keep this guard on the card. A watch can replace the action while a
  // request is still outstanding, and other missions must remain usable.
  const inFlight = useRef(false);
  const [pending, setPending] = useState<MissionAction>();
  async function run(action: MissionAction, operation: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(action);
    try {
      await operation();
    } finally {
      inFlight.current = false;
      setPending(undefined);
    }
  }
  const checkAction = (
    <FamButton
      size="sm"
      busy={pending === 'check'}
      aria-disabled={pending ? true : undefined}
      onClick={() => void run('check', onCheck)}
    >
      Check again
    </FamButton>
  );
  const removeAction = (
    <MissionConfirmation
      key="remove"
      action="remove"
      name={name}
      pending={pending}
      onConfirm={() => void run('remove', onRemove)}
    />
  );
  if (!view) {
    const [pill, tone] = watchStopped
      ? UNCHECKED_PILL
      : (KIND_PILL[answer.kind] ?? ['Mission', 'neutral']);
    const detail = watchStopped
      ? unchecked
      : answer.kind === 'unreachable'
        ? answer.message
        : undefined;
    const text =
      answer.kind === 'unreachable'
        ? 'Chat can’t check this mission with Coven right now. Chat will keep asking.'
        : answer.kind === 'checking'
          ? 'Checking whether Coven received this mission. Chat will keep asking.'
          : answer.kind === 'never-sent'
            ? 'This mission never reached Coven, so nothing ran.'
            : answer.kind === 'gone'
              ? 'Coven no longer has this mission. It may belong to a different Coven setup.'
              : answer.kind === 'unverified'
                ? 'Chat kept this mission, but its original owner could not be verified after restart.'
                : 'Restore the original Coven setup to view this mission.';
    return (
      <li tabIndex={-1} className="coven-mission fr-card" data-kind={answer.kind}>
        <div className="coven-mission-head">
          <StatusPill tone={tone}>{pill}</StatusPill>
        </div>
        {watchStopped ? (
          <output className="coven-mission-reason">
            {answer.kind === 'checking' ? 'Coven hasn’t confirmed receipt. ' : ''}
            Automatic updates stopped. Choose Check again to resume.
          </output>
        ) : (
          <p className="coven-mission-reason">{text}</p>
        )}
        {detail !== undefined ? <TechnicalDetails detail={[detail]} /> : null}
        {answer.kind === 'gone' ? (
          removeAction
        ) : (
          <div className="coven-missions-actions">
            {watching(answer) || answer.kind === 'mismatch' ? (
              checkAction
            ) : (
              <FamButton size="sm" disabled={!!pending} onClick={onDismiss}>
                Dismiss
              </FamButton>
            )}
          </div>
        )}
      </li>
    );
  }
  // A finished mission can't change, so only an open one can be out of date.
  const stale = !view.terminal && unchecked !== undefined;
  const [pill, tone]: [string, PillTone] = stale
    ? UNCHECKED_PILL
    : [STATE_LABEL[view.state], STATE_TONE[view.state]];
  const stopUnconfirmed =
    !view.terminal &&
    (view.cancellation === 'pending' || view.cancellation === 'recovery_required');
  const cancellable =
    !stopUnconfirmed && ['queued', 'running', 'needs_approval'].includes(view.state);
  const usage = usageText(view);
  const held = !view.terminal && view.state === 'reconciling';
  const technical = (
    <TechnicalDetails
      detail={[
        `Mission ${view.missionId}`,
        `Owner ${view.principalId}`,
        `Format ${view.envelopeId}`,
        ...(stale ? [unchecked] : []),
      ]}
    />
  );
  const facts = (
    <div className="fr-rows">
      <div className="fr-row">
        <span className="fr-row-label">Owner</span>
        <span className="fr-row-value">
          <bdi>{ownerText(view.principalId)}</bdi>
        </span>
      </div>
      <div className="fr-row">
        <span className="fr-row-label">Project</span>
        <code className="fr-row-value coven-row-value--path" title={view.projectCwd}>
          <PathText path={view.projectCwd} />
        </code>
      </div>
      <div className="fr-row">
        <span className="fr-row-label">May read</span>
        {view.scopes ? (
          <ul className="fr-row-value coven-missions-scope-list">
            {view.scopes.map((scope) => (
              <li key={`${scope.path}:${scope.recursive}`}>
                <ScopeText scope={scope} />
              </li>
            ))}
          </ul>
        ) : (
          <span className="fr-row-value coven-missions-wrap">
            {view.envelopeId === OLDER_FORMAT
              ? `Sent in an older format, ${view.envelopeId}, with no list of files`
              : 'No files were listed'}
          </span>
        )}
      </div>
      <div className="fr-row">
        <span className="fr-row-label">Sent</span>
        {/* Dated as Overview dates Last activity (#809). */}
        <time className="fr-row-value" dateTime={view.submittedAt}>
          {formatAbsoluteTime(view.submittedAt)}
        </time>
      </div>
      {view.result ? (
        <div className="fr-row">
          <span className="fr-row-label">Reports</span>
          <span className="fr-row-value">{view.result.reports}</span>
        </div>
      ) : null}
      {usage ? (
        <div className="fr-row">
          <span className="fr-row-label">Usage</span>
          <span className="fr-row-value coven-mission-usage">{usage}</span>
        </div>
      ) : null}
    </div>
  );
  return (
    <li tabIndex={-1} className="coven-mission fr-card" data-state={view.state}>
      <div className="coven-mission-head">
        <span className="coven-mission-title" title={view.statement}>
          {view.statement}
        </span>
        <StatusPill tone={tone}>{pill}</StatusPill>
      </div>
      {stale ? (
        <output className="coven-mission-reason">
          Chat can’t check this mission with Coven right now. It was last seen as “
          {STATE_LABEL[view.state]}”, which may be out of date.{' '}
          {watchStopped
            ? 'Automatic updates stopped. Choose Check again to resume.'
            : 'Chat will keep asking.'}
        </output>
      ) : stopUnconfirmed ? (
        <output className="coven-mission-reason">
          {view.cancellation === 'pending'
            ? 'Coven received the stop request. The mission may still be running.'
            : `You asked Coven to stop this mission, but Coven can’t confirm that it did. Part of it may have run. ${holdText(name)}`}
        </output>
      ) : view.reason ? (
        <p className="coven-mission-reason">
          {reasonText(view, name, ready)}
          {held && view.reason !== 'ambiguous_execution' ? ` ${holdText(name)}` : null}
        </p>
      ) : null}
      {answer.kind === 'settled' ? (
        <p className="coven-mission-reason">
          The mission had already finished, so there was nothing to cancel.
        </p>
      ) : null}
      {view.result?.reports ? (
        <p className="coven-mission-reason">
          Coven counts {view.result.reports === 1 ? 'one report' : `${view.result.reports} reports`}{' '}
          from this mission. Chat can’t show {view.result.reports === 1 ? 'it' : 'them'}.
        </p>
      ) : null}
      {view.cancellation === 'lost_to_completion' ? (
        <p className="coven-mission-reason">The mission finished before the cancel reached it.</p>
      ) : null}
      {view.terminal ? (
        // It's over, so the list reads as outcomes and the rest is a press away.
        <>
          <p className="coven-mission-when">
            <time dateTime={view.submittedAt}>Sent {formatAbsoluteTime(view.submittedAt)}</time>
          </p>
          <Disclosure label="Mission details">
            {facts}
            {technical}
          </Disclosure>
        </>
      ) : (
        <>
          {facts}
          {technical}
        </>
      )}
      {stale || stopUnconfirmed || held ? (
        <div className="coven-missions-actions">{checkAction}</div>
      ) : cancellable ? (
        <MissionConfirmation
          key="cancel"
          action="cancel"
          name={name}
          pending={pending}
          onConfirm={() => void run('cancel', onCancel)}
        />
      ) : view.terminal ? (
        removeAction
      ) : null}
    </li>
  );
}
