"""Check the installed QA app's receipts against the saved sessions and recorded requests."""
import json
import sqlite3
import sys
from pathlib import Path

base = Path(sys.argv[1])
def rows(path):
    return [json.loads(line) for line in path.read_text().splitlines() if line]

db = sqlite3.connect((base / 'home/.coven/coven.sqlite3').as_uri() + '?mode=ro', uri=True)
db.row_factory = sqlite3.Row
requests = rows(base / 'provider.jsonl')
receipts = {r['label']: r['data'] for r in rows(base / 'receipts.jsonl')}
summary = {'identities': receipts['installed identities'], 'cases': {}}
for who in (['Twelve', 'Ten'] if base.name == 'clean' else ['Twelve']):
    sessions = db.execute('select id,conversation_id,exit_code from sessions where familiar_id=? order by created_at,rowid', (who.lower(),)).fetchall()
    budgets = []
    for session in sessions:
        path = base / 'home/.local/share/ai.opencoven.chat/coven-transcripts' / (session['id'] + '.jsonl')
        terminal = [e for e in rows(path) if e['type'] == 'result' and e.get('turn_budget')][-1]
        budgets.append(terminal['turn_budget'])
    assert len({s['conversation_id'] for s in sessions}) == 1
    expected = [(12,11)] if who == 'Twelve' else [(10,10),(10,1)]
    assert budgets == [dict(max_turns=m, consumed=c, source='explicit') for m,c in expected]
    assert [s['exit_code'] for s in sessions] == ([0] if who == 'Twelve' else [1,0])
    calls = [r['applied'] for r in requests if r['who'] == who]
    assert calls == [list(range(1, i + 1)) for i in range(11)]
    assert (base / (who + '.ledger')).read_text().splitlines() == [f'proof-{who}-{i}' for i in range(1,11)]
    summary['cases'][who] = {'budgets': budgets, 'requests': len(calls), 'sessions': [dict(s) for s in sessions]}
if base.name == 'clean':
    assert receipts['exhausted turn survived relaunch']['requests'] == 10
print(json.dumps(summary, indent=2))
