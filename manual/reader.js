const $ = (selector) => document.querySelector(selector);
const all = (selector) => Array.from(document.querySelectorAll(selector));
const theme = $('#theme');
function apply() {
  document.documentElement.dataset.theme = theme.value;
  try {
    localStorage.setItem('manual-theme', theme.value);
  } catch {}
}
try {
  theme.value = localStorage.getItem('manual-theme') || 'System';
} catch {}
theme.onchange = apply;
apply();
const menu = $('.menu');
menu.onclick = () => {
  const open = menu.getAttribute('aria-expanded') === 'true';
  menu.setAttribute('aria-expanded', String(!open));
  $('#sections').classList.toggle('open', !open);
  $('main').inert = !open;
  if (!open) $('#sections summary').focus();
};
matchMedia('(max-width:800px)').addEventListener('change', () => {
  if ($('#sections').classList.contains('open')) menu.click();
});
const dialog = $('dialog'),
  input = $('dialog input'),
  results = $('#results');
let entries;
function search() {
  const words = input.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = entries
    .map((entry) => {
      const title = entry.title.toLowerCase(),
        body = entry.body.toLowerCase();
      const score = words.map((word) => (title.includes(word) ? 10 : body.includes(word) ? 1 : 0));
      return { entry, rank: score.includes(0) ? -1 : score.reduce((a, b) => a + b, 0) };
    })
    .filter((x) => x.rank >= 0)
    .sort((a, b) => b.rank - a.rank);
  results.replaceChildren();
  $('dialog [role=status]').textContent = matches.length
    ? matches.length + ' sections'
    : 'No matches. Try “setup”, “draft” or “engine”.';
  for (const { entry } of matches) {
    const a = document.createElement('a'),
      snippet = document.createElement('small');
    a.href = entry.url;
    a.textContent = entry.title;
    const start = Math.max(0, entry.body.toLowerCase().indexOf(words[0]) - 36);
    snippet.textContent = (start ? '…' : '') + entry.body.slice(start, start + 125) + '…';
    a.append(snippet);
    a.onclick = () => dialog.close();
    results.append(a);
  }
  results.scrollTop = 0;
}
$('#find').onclick = async () => {
  dialog.showModal();
  input.focus();
  input.select();
  try {
    entries ??= await (await fetch('/search.json')).json();
    input.oninput = search;
    search();
  } catch {
    $('dialog [role=status]').textContent = 'Search unavailable. Use the section menu.';
  }
};
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (!dialog.open) $('#find').click();
  } else if (e.key === 'Escape' && !dialog.open && $('#sections').classList.contains('open')) {
    menu.click();
    menu.focus();
  } else if (dialog.open && e.target === input && (e.key === 'ArrowDown' || e.key === 'Enter')) {
    e.preventDefault();
    if (e.key === 'Enter') results.firstChild?.click();
    else results.firstChild?.focus();
  }
});
for (const button of all('.sample button')) {
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(button.nextElementSibling.textContent);
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Select code to copy';
    }
    setTimeout(() => (button.textContent = 'Copy'), 2200);
  };
}
const tabs = all('[data-tab]');
function syncTab(scroll = true) {
  const target = document.getElementById(location.hash.slice(1));
  const name = target?.closest('[data-panel]')?.dataset.panel;
  if (!name && $('.tabs [aria-pressed=true]')) return;
  for (const panel of all('[data-panel]')) panel.hidden = panel.dataset.panel !== (name || 'macos');
  for (const button of tabs)
    button.setAttribute('aria-pressed', String(button.dataset.tab === (name || 'macos')));
  if (name && scroll) target.scrollIntoView();
}
for (const button of tabs)
  button.onclick = () => {
    history.replaceState(null, '', '#' + button.dataset.tab);
    syncTab(false);
  };
addEventListener('hashchange', syncTab);
syncTab();
