import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import gfm from 'remark-gfm';
import {
  latest,
  pages,
  platforms,
  repo,
  requirements,
  rev,
  reviewed,
  source,
  subtopics,
  terms,
} from './book.js';
import { lessons } from './lessons.js';
import { flows, tasks } from './reference.js';

const root = 'manual/dist';
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
function write(name: string, text: string) {
  writeFileSync(root + '/' + name, text + '\n');
}
function json(name: string, data: unknown) {
  write(name + '.json', JSON.stringify(data, null, 2));
}
for (const name of ['style.css', 'reader.js', 'window.png'])
  copyFileSync('manual/' + name, root + '/' + name);
copyFileSync('assets/brand/chat-app-icon.svg', root + '/icon.svg');
for (const name of ['inter', 'jetbrains-mono']) {
  const folder = 'node_modules/@fontsource-variable/' + name;
  copyFileSync(
    folder + '/files/' + name + '-latin-wght-normal.woff2',
    root + '/' + name + '.woff2',
  );
  copyFileSync(folder + '/LICENSE', root + '/' + name + '-LICENSE');
}
const href = (id: string) => (id === 'welcome' ? '/' : '/' + id + '/');
const sections = Map.groupBy(pages, (p) => p.section);
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\d\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
const links = new Set<string>();
const routes = new Set<string>();
const files = new Set<string>();
function checkFile(file: string) {
  if (!existsSync(file) || file.includes('..')) throw Error('Check source ' + file);
  files.add(file);
}
function normalize(text: string) {
  let code = false;
  const lines: string[] = [];
  for (const line of text.split('\n')) {
    if (/^(~~~|```)/.test(line)) code = !code;
    const last = lines.at(-1);
    if (
      !code &&
      last &&
      !/^(#|>|\||~~~|```)/.test(last) &&
      /^\s*[^\s#>|~]/.test(line) &&
      !/^([-*+] |\d+\. |```)/.test(line)
    )
      lines[lines.length - 1] += ' ' + line.trim();
    else lines.push(line);
  }
  if (code) throw Error('Unclosed code fence');
  return lines.join('\n');
}
function diagram(flow: string) {
  const labels = flow.split(' > ');
  return (
    <svg
      className="flow"
      role="img"
      aria-label={flow}
      viewBox={`0 0 300 ${labels.length * 49 - 10}`}
    >
      {labels.map((s, i) => (
        <g key={s} transform={`translate(1 ${49 * i + 1})`}>
          <rect width="298" height="35" rx="7" />
          <text x="13" y="22">
            {i + 1}
          </text>
          <text x="158" y="22" textAnchor="middle">
            {s}
          </text>
          {i < labels.length - 1 && <path d="M149 35v13m-4-5 4 5 4-5" />}
        </g>
      ))}
    </svg>
  );
}
const index = pages.map(({ id, title, status, section, files }) => ({
  id,
  title,
  status,
  section,
  files,
  url: href(id),
  markdown: '/' + id + '.md',
  reviewed,
  revision: rev,
  owner: 'OpenCoven Chat',
}));
json('index', index);
json('glossary', terms);
json('requirements', {
  reviewed,
  revision: rev,
  requirements: requirements.map((row) => ({ ...row, url: '/requirements/#' + slug(row.title) })),
});
json(
  'verification',
  tasks.map(([task, paths, command, verify, boundary]) => ({
    task,
    paths: paths.split(' '),
    command,
    verify,
    boundary,
  })),
);
json(
  'feature-map',
  index
    .filter((x) => x.section === 'Use Chat')
    .map((x) => ({ feature: x.title, url: x.url, sources: x.files.map(source) })),
);
if (lessons.length !== 15 || flows.length !== 10 || tasks.length !== 9)
  throw Error('Review manual coverage before changing the inventory');
for (const [id, , minutes, need, steps, check, fix, next] of lessons) {
  if (
    minutes <= 0 ||
    !need ||
    steps.length < 2 ||
    !check ||
    !fix ||
    !index.some((p) => p.id === next)
  )
    throw Error('Incomplete tutorial ' + id);
}
const full: string[] = [];
const search: { url: string; title: string; body: string; section: string }[] = [];
for (const [i, page] of pages.entries()) {
  const { id, title, section, status } = page;
  if (
    page.md.includes('undefined') ||
    !/^[a-z0-9-]+$/.test(id) ||
    !title ||
    !status ||
    !section ||
    page.md.length < 100 ||
    routes.has(href(id))
  )
    throw Error('Invalid page ' + id);
  page.files.forEach(checkFile);
  routes.add(href(id));
  const body = normalize(page.md)
    .split('\n\n')
    .map((part) => {
      const lead = Object.keys(subtopics).find((key) => part.startsWith(key));
      return lead
        ? '## ' + subtopics[lead] + '\n\n' + part
        : part.replace(/^### Updates$/, '## Updates');
    })
    .join('\n\n')
    .replaceAll(':white_check_mark:', 'Yes')
    .replaceAll(':x:', 'No');
  const headings = [...body.matchAll(/^## (.+)$/gm)].map((m) => m[1]);

  const contents = [...headings, 'Sources'].map((h) => (
    <a key={h} href={'#' + slug(h)}>
      {h}
    </a>
  ));
  const md =
    '# ' +
    title +
    '\n\nOpenCoven Chat · ' +
    status +
    ' · Reviewed ' +
    reviewed +
    '\n\n' +
    body +
    '\n\n## Sources\n\n' +
    page.files.map((f) => '- [' + f + '](' + source(f) + ')').join('\n');
  full.push(md);
  write(id + '.md', md);
  for (const part of body.split(/^## /m)) {
    if (!part.trim()) continue;
    const heading = part.split('\n')[0];
    const isHeading = headings.includes(heading);
    search.push({
      title: title + (isHeading ? ' · ' + heading : ''),
      url: href(id) + (isHeading ? '#' + slug(heading) : ''),
      body: part
        .replace(/\]\([^)]+\)/g, ']')
        .replace(/[*#`~[\]]/g, '')
        .replace(/\s+/g, ' '),
      section,
    });
  }
  const home = id === 'welcome';
  const render = (text: string) => (
    <Markdown
      skipHtml
      remarkPlugins={[gfm]}
      components={{
        h2: ({ children }) => (
          <h2 id={slug(String(children))}>
            <a href={'#' + slug(String(children))}>{children}</a>
          </h2>
        ),
        h3: ({ children }) => <h3 id={slug(String(children))}>{children}</h3>,
        p: ({ children }) => {
          const flow = flows.find((f) => f[1].replaceAll(' > ', ' → ') === children);
          return flow ? diagram(flow[1]) : <p>{children}</p>;
        },
        table: ({ children }) => (
          <section className="table" aria-label="Scrollable table">
            <table>{children}</table>
          </section>
        ),
        pre: ({ children }) => (
          <div className="sample">
            <button type="button" aria-live="polite">
              Copy
            </button>
            <pre>{children}</pre>
          </div>
        ),
        code: ({ children, className }) => (
          <code className={className}>
            {className
              ? Array.from(
                  String(children).matchAll(
                    /(\b(?:pnpm|git|const|cargo|node|expect|it|gh|corepack|Get-FileHash|sha256sum|shasum)\b|--?[\w-]+)|[^\w-]+|[\w-]+/g,
                  ),
                  (match) => (match[1] ? <b key={match.index}>{match[0]}</b> : match[0]),
                )
              : children}
          </code>
        ),
      }}
    >
      {text}
    </Markdown>
  );
  const previous = index[i - 1],
    next = index[i + 1];
  const html =
    '<!doctype html>' +
    renderToStaticMarkup(
      <html lang="en">
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>{title + ' · Chat manual'}</title>
          <link rel="icon" href="/icon.svg" />
          <link rel="stylesheet" href="/style.css" />
          <script src="/reader.js" defer />
        </head>
        <body>
          <a className="skip" href="#content">
            Skip to content
          </a>
          <header>
            <button type="button" className="menu" aria-expanded="false" aria-controls="sections">
              Menu
            </button>
            <a className="brand" href="/">
              <img src="/icon.svg" width="33" height="33" alt="" />
              Coven Chat <small>Manual</small>
            </a>
            <button type="button" id="find">
              Search <kbd>⌘ K</kbd>
            </button>
            <select aria-label="Theme" id="theme">
              <option>System</option>
              <option>Light</option>
              <option>Dark</option>
            </select>
          </header>
          <div className="shell">
            <nav id="sections" aria-label="Manual">
              {[...sections].map(([group, items]) => (
                <details key={group} open={group === section || group === 'Start here'}>
                  <summary>{group}</summary>
                  {items.map((p) => (
                    <a key={p.id} href={href(p.id)} aria-current={p === page ? 'page' : undefined}>
                      {p.title}
                    </a>
                  ))}
                </details>
              ))}
              <a className="repo" href={repo}>
                GitHub ↗
              </a>
            </nav>
            <main id="content" tabIndex={-1}>
              <nav className="crumb" aria-label="Breadcrumb">
                <a href="/">Manual</a> / <a href={href(sections.get(section)![0].id)}>{section}</a>{' '}
                / {title}
              </nav>
              <article className={home ? 'home' : ''}>
                <div className="eyebrow">{status}</div>
                <h1>{title}</h1>
                {headings.length >= 3 && !home && (
                  <details className="contents">
                    <summary>On this page</summary>
                    {contents}
                  </details>
                )}
                {home && (
                  <>
                    <p className="intro">{body.split('\n')[0]}</p>
                    <div className="actions">
                      <a href="/install/">Install Chat →</a>
                      <a href="/develop/">Build from source</a>
                    </div>
                  </>
                )}
                {id === 'install' ? (
                  <>
                    {render(body.split('## macOS')[0])}
                    <fieldset className="tabs" aria-label="Installation platform">
                      {platforms.map((p) => (
                        <button type="button" key={p} data-tab={slug(p)}>
                          {p}
                        </button>
                      ))}
                    </fieldset>
                    {platforms.map((p, n) => (
                      <section key={p} data-panel={slug(p)}>
                        {render(
                          '## ' +
                            p +
                            body
                              .split('## ' + p + '\n')[1]
                              .split('\n## ' + (platforms[n + 1] ?? 'Open Chat') + '\n')[0]
                              .replace(/^/, '\n'),
                        )}
                      </section>
                    ))}
                    {render('## Open Chat' + body.split('## Open Chat')[1])}
                  </>
                ) : (
                  render(home ? body.slice(body.indexOf('\n')) : body)
                )}
                {(home || id === 'window') && (
                  <figure>
                    <a href="/window.png">
                      <img
                        width="1440"
                        height="840"
                        src="/window.png"
                        alt="Familiar list on the left, an unsent draft in the center and Overview on the right"
                      />
                    </a>
                    <figcaption>
                      Chat on main · Browser preview with synthetic data. Open for full size.
                    </figcaption>
                  </figure>
                )}
                <h2 id="sources">Sources</h2>
                <div className="sources">
                  {page.files.map((f) => (
                    <a key={f} href={source(f)}>
                      {f}
                    </a>
                  ))}
                </div>
                <footer>
                  OpenCoven Chat · Reviewed {reviewed} · <a href={'/' + id + '.md'}>Markdown</a>
                </footer>
              </article>
              <nav aria-label="Reading order" className="order">
                {previous && <a href={previous.url}>← {previous.title}</a>}
                {next && <a href={next.url}>{next.title} →</a>}
              </nav>
            </main>
            <aside>
              <strong>On this page</strong>
              {contents}
              <hr />
              <a href="/troubleshoot/">Troubleshooting</a>
              <a href="/releases/">{latest} notes</a>
            </aside>
          </div>
          <dialog aria-label="Search manual">
            <form method="dialog">
              <input
                type="search"
                aria-label="Search all guides"
                placeholder="Search the manual…"
                autoComplete="off"
              />
              <button type="submit">Close</button>
            </form>
            <output />
            <div id="results" />
          </dialog>
        </body>
      </html>,
    );
  const anchors = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  if (new Set(anchors).size !== anchors.length) throw Error('Duplicate anchor ' + id);
  for (const a of anchors) routes.add(href(id) + '#' + a);
  for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g))
    links.add(m[1].startsWith('#') ? href(id) + m[1] : m[1].replaceAll('&amp;', '&'));
  mkdirSync(root + href(id), { recursive: true });
  write(href(id).slice(1) + 'index.html', html);
}
json('search', search);
write(
  'llms.txt',
  '# Coven Chat\n\n[Agent orientation](/agents.md) · [Coven requirements](/requirements.json) · [Full text](/llms-full.txt)\n\n' +
    index.map((p) => '- [' + p.title + '](' + p.markdown + ') · ' + p.status).join('\n'),
);
write('llms-full.txt', full.join('\n\n---\n\n'));
for (const link of links) {
  if (link.startsWith('https://')) {
    if (link.startsWith(source(''))) checkFile(link.slice(source('').length).split('#')[0]);
    new URL(link);
  } else if (
    !routes.has(link) &&
    (!link.startsWith('/') || !existsSync(root + link) || link.endsWith('/'))
  )
    throw Error('Broken link ' + link);
}
for (const p of index)
  if (!links.has(p.url) || !search.some((s) => s.url.split('#')[0] === p.url))
    throw Error('Orphan ' + p.id);
for (const [, , , paths] of flows) paths.split(' ').forEach(checkFile);
for (const [, paths] of tasks) paths.split(' ').forEach(checkFile);
write(
  '404.html',
  '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page not found · Coven Chat</title><link rel="stylesheet" href="/style.css"><main><h1>Page not found</h1><p>This address may have changed. <a href="/">Search the manual</a> or <a href="/troubleshoot/">find a fix</a>.</p></main></html>',
);
writeFileSync(
  '.artifacts/manual/links.txt',
  [...links].filter((x) => x.startsWith('https://')).join('\n'),
);
console.log(
  index.length,
  'pages,',
  lessons.length,
  'tutorials,',
  flows.length,
  'flows,',
  files.size,
  'source paths,',
  search.length,
  'search sections',
);
