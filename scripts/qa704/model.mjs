import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

export async function model(out) {
  const seen = [], anchors = new Map(), held = new Set();
  const server = createServer(async (req, res) => {
    try {
      if (req.url?.split('?')[0] !== '/v1/messages') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{"input_tokens":5}');
      }
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const { messages, model, tools, stream } = JSON.parse(raw);
      const text = msg => typeof msg.content === 'string' ? msg.content : msg.content.filter(b => b.type === 'text').map(b => b.text).join(' ');
      if (!tools?.length && messages.length === 1 && text(messages[0]).startsWith('Please analyze the following conversation transcript from a coding session')) {
        appendFileSync(join(out, 'background-memory.jsonl'), JSON.stringify({ at: new Date().toISOString(), messages }) + '\n');
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ id: 'msg_memory', type: 'message', role: 'assistant', model, content: [{ type: 'text', text: '[]' }], stop_reason: 'end_turn', usage: {input_tokens: 5, output_tokens: 1} }));
      }
      const prompts = messages.filter(m => m.role === 'user').map(text).join('\n');
      const marker = [...prompts.matchAll(/\[\[qa (Fresh|Saved|Twelve|Ten|Long) (wait|keep|recall|budget)\]\]/g)].at(-1);
      assert.ok(marker, 'No scenario marker');
      const [, who, action] = marker;
      const results = messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(b => b.type === 'tool_result') : []);
      const applied = results.flatMap(r => {
        assert.ok(!r.is_error, JSON.stringify(r));
        const match = JSON.stringify(r.content).match(new RegExp('proof-' + who + '-(\\d+)'));
        return match ? [Number(match[1])] : [];
      });
      const expected = Array.from({ length: applied.length }, (_, i) => i + 1);
      assert.deepEqual(applied, expected);
      const observed = { who, action, applied, at: new Date().toISOString() };
      seen.push(observed);
      appendFileSync(join(out, 'provider.jsonl'), JSON.stringify({ ...observed, messages }) + '\n');
      let body = [];
      const say = s => ({ type: 'text', text: s });
      if (action === 'wait' || (who === 'Long' && applied.length === 11)) {
        observed.held = true;
        held.add(res);
        res.on('close', () => held.delete(res));
        return;
      }
      if (action === 'keep') {
        const secret = 'Recorded anchor ' + randomBytes(8).toString('hex');
        anchors.set(who, secret);
        body = [say(secret)];
      } else if (action === 'recall') {
        const anchor = anchors.get(who);
        assert.ok(anchor && messages.some(m => m.role === 'assistant' && text(m).includes(anchor)), 'Missing prior assistant anchor in engine history');
        body = [say('Recovered ' + anchor)];
      } else if (applied.length < (who === 'Long' ? 11 : 10)) {
        assert.ok(tools.some(t => t.name === 'Bash'), 'No Bash tool');
        const n = applied.length + 1;
        const token = 'proof-' + who + '-' + n;
        const path = join(out, who + '.ledger');
        assert.match(path, /^[/A-Za-z0-9_.-]+$/);
        body = [say('Completed work for ' + who + ' step ' + n + '.'), { type: 'tool_use', id: 'toolu_' + who + '_' + n, name: 'Bash', input: { command: "printf '%s\\n' " + token + " >> " + path + " && printf '%s\\n' " + token, description: 'Record one completed qualification step' } }];
      } else {
        body = [say('All ten saved operations verified for ' + who + '.')];
      }
      const tool = body.some(b => b.type === 'tool_use');
      const msg = { id: 'msg_' + seen.length, type: 'message', role: 'assistant', model, content: body, stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 5, output_tokens: 5 } };
      if (!stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(msg));
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      const emit = (type, fields = {}) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n');
      emit('message_start', { message: { ...msg, content: [], stop_reason: null } });
      body.forEach((b, index) => {
        emit('content_block_start', { index, content_block: b.type === 'text' ? say('') : { ...b, input: {} } });
        emit('content_block_delta', { index, delta: b.type === 'text' ? { type: 'text_delta', text: b.text } : { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
        emit('content_block_stop', { index });
      });
      emit('message_delta', { delta: { stop_reason: msg.stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } });
      emit('message_stop');
      res.end();
    } catch (error) {
      appendFileSync(join(out, 'provider-errors.log'), error.stack + '\n');
      res.writeHead(500);
      res.end(String(error));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { seen, anchors, held, url: 'http://127.0.0.1:' + server.address().port, close() { server.closeAllConnections(); server.close(); } };
}
