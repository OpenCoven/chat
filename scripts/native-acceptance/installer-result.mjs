// Only a completed review reply with a matching model request is a pass.
// Never turn an unreadable fixture log into evidence of zero requests.
export function installerResult(facts, readLog, completed) {
  const incomplete = (providerRequests, problem) => ({
    ...facts,
    outcome: 'incomplete',
    providerRequests,
    problem,
  });
  let messages;
  try {
    messages = readLog()
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const row = JSON.parse(line);
        if (typeof row.method !== 'string' || typeof row.path !== 'string') throw new Error();
        return row;
      })
      .filter((row) => row.method === 'POST' && row.path === '/v1/messages');
  } catch {
    return incomplete(null, 'Cannot verify model requests in requests.jsonl');
  }
  const providerRequests = messages.length;
  if (facts.outcome === 'run-budget capability rejected' && providerRequests !== 0)
    return incomplete(providerRequests, 'A model request contradicts the pre-dispatch rejection');
  if (completed && !messages.some((row) => row.token === 'reviewrace'))
    return incomplete(providerRequests, 'Expected a model request for the review reply');
  return { ...facts, providerRequests, outcome: completed ? 'completed' : facts.outcome };
}
