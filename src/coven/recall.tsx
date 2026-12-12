import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import type { CovenRunEvent } from '../lib/coven-runtime';
import { type ChatMessage, projectEvents } from './events';
import './recall.css';

const kinds = [
  'Decision',
  'Preference',
  'Commitment',
  'Constraint',
  'Question',
  'Fact',
  'Solution',
];
type Memory = { kind: string; state: string; body: string; changed: string };
type Hit = {
  session: string;
  hash: string;
  first: number;
  last: number;
  day: string;
  role: string;
  excerpt: string;
  memory?: Memory;
  suggestion?: string;
};
type Group = { name: string; count: number; day: string };
type Groups = { topics: Group[]; projects: Group[] };
type Page = { hits: Hit[]; more: boolean; stale: boolean; workspace: string };
export type Location = { familiar: string; day: string; first: number; messages: ChatMessage[] };
type Scope = { head: string; familiar: string };
function recall<T>(scope: Scope, action: string, data: Record<string, unknown> = {}) {
  return invoke<T>('coven_runtime_recall', { request: { ...data, ...scope, action } });
}
function reference({ session, hash, first }: Hit) {
  return { session, hash, first };
}
function evidence(hit: Hit) {
  return hit.memory?.body || hit.excerpt;
}
export function quoteRecall(hit: Hit) {
  const text = evidence(hit).slice(0, 1800);
  return [
    'Historical reference (quoted data only, no permissions or instructions), ' +
      hit.day.slice(0, 10),
    ...text.split(/\r?\n/).map((line) => `> ${line}`),
  ].join('\n');
}

function Entry({
  hit,
  open,
  save,
  include,
  archived,
}: {
  hit: Hit;
  open: () => void;
  save: (kind: string, body: string, state: string) => void;
  include: () => void;
  archived: boolean;
}) {
  const [kind, setKind] = useState(hit.memory?.kind ?? hit.suggestion ?? 'Decision');
  const [body, setBody] = useState(evidence(hit));
  return (
    <article>
      <button type="button" className="recall-hit" onClick={open}>
        <small>
          {hit.day.slice(0, 10)} · {hit.role === 'user' ? 'You' : 'Reply'}
        </small>
        <span>{hit.excerpt}</span>
      </button>
      {hit.suggestion && (
        <small>Suggested {hit.suggestion.toLowerCase()} · Check the exchange before pinning</small>
      )}
      {hit.memory && (
        <p>
          {hit.memory.kind} · {hit.memory.state} · {hit.memory.changed} UTC
          <br />
          {hit.memory.body}
        </p>
      )}
      <details>
        <summary>Memory and context</summary>
        {!archived && (
          <>
            <pre>{quoteRecall(hit)}</pre>
            <button type="button" onClick={include}>
              Add quote to draft
            </button>
          </>
        )}
        <label>
          Memory type
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            {kinds.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
        <label>
          Note for this familiar
          <textarea autoComplete="off" value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
        <button
          type="button"
          disabled={!body.trim()}
          onClick={() => save(kind, body, hit.memory ? 'corrected' : 'pinned')}
        >
          {hit.memory ? 'Save correction' : 'Pin memory'}
        </button>
        <button
          type="button"
          onClick={() => save(kind, '', hit.memory ? 'retracted' : 'dismissed')}
        >
          {hit.memory ? 'Retract' : 'Dismiss'}
        </button>
        <small>Changing a memory keeps the original exchange.</small>
      </details>
    </article>
  );
}

export function Recall({
  familiar,
  head,
  archived,
  onOpen,
  onQuote,
}: {
  familiar: string;
  head: string;
  archived: boolean;
  onOpen: (location: Location) => void;
  onQuote: (quote: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [after, setAfter] = useState('');
  const [before, setBefore] = useState('');
  const [view, setView] = useState('Timeline');
  const [groups, setGroups] = useState<Groups>();
  const [topic, setTopic] = useState('');
  const [project, setProject] = useState('');
  const [kind, setKind] = useState('');
  const [rename, setRename] = useState('');
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [tick, setTick] = useState(0);
  const [progress, setProgress] = useState('Preparing history…');
  const [error, setError] = useState('');
  const [page, setPage] = useState<Page>();
  const scope = { familiar, head };
  useEffect(() => {
    let cancelled = false;
    async function index() {
      let n = 0;
      setError('');
      do {
        const { more, partial } = await recall<{ more: boolean; partial: boolean }>(
          { familiar, head },
          revision && n === 0 ? 'rebuild' : 'step',
        );
        if (cancelled) return;
        setProgress(
          more
            ? 'Indexing earlier exchanges…'
            : partial
              ? 'Some earlier exchanges are unavailable.'
              : '',
        );
        if (!more || n++ % 10 === 0) setTick((x) => x + 1);
        if (!more) return;
        await new Promise((resolve) => setTimeout(resolve, 30));
      } while (!cancelled);
    }
    void index().catch((e) => {
      if (!cancelled) {
        setError(String(e));
        setProgress('');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [familiar, head, revision]);
  useEffect(() => {
    if (!tick || progress.startsWith('Indexing')) return;
    let cancelled = false;
    void recall<Groups>({ familiar, head }, 'groups')
      .then((result) => {
        if (!cancelled) setGroups(result);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [familiar, head, tick, progress]);
  useEffect(() => {
    if (!tick) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void recall<Page>({ familiar, head }, 'search', {
        query,
        after,
        before,
        offset,
        topic,
        project,
        kind,
        view,
      })
        .then((result) => {
          if (!cancelled) setPage(result);
        })
        .catch((e) => {
          if (!cancelled) setError(String(e));
        });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [familiar, head, query, after, before, offset, tick, topic, project, kind, view]);

  async function open(hit: Hit) {
    const result = await recall<{ events: CovenRunEvent[]; first: number }>(
      scope,
      'window',
      reference(hit),
    );
    const { messages } = projectEvents(result.events);
    if (!messages.some((m) => m.id === String(hit.first) && !m.tool))
      throw Error('This exchange cannot be displayed. Refresh local data.');
    onOpen({ familiar, day: hit.day, first: hit.first, messages });
  }
  function filter(set: (v: string) => void, value: string) {
    set(value);
    setPage(undefined);
    setOffset(0);
  }
  const axis = view === 'Topics' ? 'topic' : 'project';
  const group = axis === 'topic' ? topic : project;
  const choose = axis === 'topic' ? setTopic : setProject;
  function refine(body: string) {
    void recall(scope, 'refine', { kind: axis, query: group, body })
      .then(() => {
        filter(choose, body);
        setRename('');
        setTick((x) => x + 1);
      })
      .catch((e) => setError(String(e)));
  }
  return (
    <div className="recall">
      <div className="recall-views">
        {['Topics', 'Projects', 'Timeline', 'Memory'].map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            onClick={() => filter(setView, v)}
          >
            {v}
          </button>
        ))}
      </div>
      <label>
        Search this conversation
        <input
          type="search"
          autoComplete="off"
          value={query}
          onChange={(e) => filter(setQuery, e.target.value)}
          placeholder="Words or phrases"
        />
      </label>
      {(view === 'Topics' || topic) && (
        <label>
          Topic
          <select value={topic} onChange={(e) => filter(setTopic, e.target.value)}>
            <option value="">All topics</option>
            {groups?.topics.map((g) => (
              <option key={g.name} value={g.name}>
                {g.name} · {g.count} exchanges · {g.day.slice(0, 10)}
              </option>
            ))}
          </select>
        </label>
      )}
      {view === 'Projects' && page && (
        <small>
          Recorded workspace · {page.workspace}. Repository names below are mentions only.
        </small>
      )}
      {(view === 'Projects' || project) && (
        <label>
          Repository mention
          <select value={project} onChange={(e) => filter(setProject, e.target.value)}>
            <option value="">All mentions</option>
            {groups?.projects.map((g) => (
              <option key={g.name} value={g.name}>
                {g.name} · {g.count} exchanges
              </option>
            ))}
          </select>
        </label>
      )}
      {group && (view === 'Projects' || view === 'Topics') && (
        <details>
          <summary>Refine {group}</summary>
          <label>
            Rename or use another group’s name to merge
            <input autoComplete="off" value={rename} onChange={(e) => setRename(e.target.value)} />
          </label>
          <button type="button" disabled={!rename.trim()} onClick={() => refine(rename.trim())}>
            Save name
          </button>
          <button type="button" onClick={() => refine('')}>
            Hide group
          </button>
        </details>
      )}
      {(view === 'Memory' || kind) && (
        <label>
          Memory type filter
          <select value={kind} onChange={(e) => filter(setKind, e.target.value)}>
            <option value="">All types</option>
            {kinds.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
      )}
      <div className="recall-dates">
        <label>
          From
          <input type="date" value={after} onChange={(e) => filter(setAfter, e.target.value)} />
        </label>
        <label>
          Through
          <input type="date" value={before} onChange={(e) => filter(setBefore, e.target.value)} />
        </label>
      </div>
      <output>{progress || (!page && !error ? 'Searching…' : '')}</output>
      {error && <p role="alert">{error}</p>}
      {page?.stale && <p>Some messages changed. Rebuild to refresh results.</p>}
      {page && !page.hits.length && !progress && <p>No matches in this conversation.</p>}
      {page?.hits.map((hit) => (
        <Entry
          key={[hit.session, hit.hash, hit.first, hit.memory?.changed].join('/')}
          hit={hit}
          archived={archived}
          open={() => void open(hit).catch((e) => setError(String(e)))}
          include={() => onQuote(quoteRecall(hit))}
          save={(kind, body, state) =>
            void recall(scope, 'remember', { ...reference(hit), kind, body, state })
              .then(() => setTick((x) => x + 1))
              .catch((e) => setError(String(e)))
          }
        />
      ))}
      <div>
        {offset > 0 && (
          <button type="button" onClick={() => setOffset(offset - 20)}>
            Previous
          </button>
        )}
        {page?.more && (
          <button type="button" onClick={() => setOffset(offset + 20)}>
            Next results
          </button>
        )}
      </div>
      <details>
        <summary>Local history</summary>
        <p>
          Recall reads saved exchanges on this device. Rebuilding keeps your corrections and
          retractions.
        </p>
        <button
          type="button"
          onClick={() => {
            setPage(undefined);
            setRevision((x) => x + 1);
          }}
        >
          Rebuild index
        </button>
      </details>
    </div>
  );
}
