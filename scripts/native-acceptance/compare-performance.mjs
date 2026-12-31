import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const stages = ['startup', 'fresh', ...Array(8).fill('resumed'), 'reopen'];
const launchMetrics = ['windowMs', 'textboxMs', 'composerMs'];
const phases = ['sendToFixtureMs', 'fixtureMs', 'emissionToVisibleMs'];
const limits = { startup: 19, fresh: 14, resumed: 14, reopen: 22 };

export function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return { n };
  const rank = (p) => sorted[Math.ceil(n * p) - 1];
  return {
    n,
    min: sorted[0],
    median: (rank(0.5) + sorted[Math.floor(n / 2)]) / 2,
    p90: rank(0.9),
    p95: rank(0.95),
    max: sorted.at(-1),
  };
}

function paired(pairs) {
  const a = pairs.map((pair) => pair[0]);
  const b = pairs.map((pair) => pair[1]);
  const differences = b.map((value, index) => value - a[index]);
  const total = (values) => values.reduce((sum, value) => sum + value, 0);
  return {
    baseline: stats(a),
    candidate: stats(b),
    delta: stats(differences),
    differences,
    improvedPercent: pairs.length
      ? (100 * differences.filter((value) => value < 0).length) / pairs.length
      : null,
    totalChange: total(differences),
    relativePercent: total(a) ? (100 * total(differences)) / total(a) : null,
  };
}

function validate(profile, index, side) {
  if (!profile) return 'missing';
  if (profile.order !== (index + side) % 2) return 'wrong order';
  if (profile.status !== 'passed') return profile.status === 'failed' ? 'failed' : 'interrupted';
  if (!Array.isArray(profile.rows) || profile.rows.length !== stages.length) return 'incomplete';
  for (const [i, stage] of stages.entries()) {
    const r = profile.rows[i];
    if (r?.stage !== stage || !Number.isFinite(r.ms) || r.ms < 0) return 'invalid timing or stage';
    if (launchMetrics.some((key) => r[key] !== undefined)) {
      if (stage !== 'startup' && stage !== 'reopen') return 'launch data on send';
      if (
        !launchMetrics.every((key) => Number.isFinite(r[key])) ||
        !(
          0 <= r.windowMs &&
          r.windowMs <= r.textboxMs &&
          r.textboxMs <= r.composerMs &&
          r.composerMs <= r.ms
        )
      )
        return 'invalid launch milestones';
    }
    if (r.native !== undefined) return 'instrumented launch';
    if (
      (stage === 'startup' || stage === 'reopen') &&
      [
        'readyMs',
        'verifiedMs',
        'listed',
        'turn',
        'fixtureMs',
        'sendToFixtureMs',
        'emissionToVisibleMs',
      ].some((key) => r[key] !== undefined)
    )
      return 'send data on launch';
    if (!Number.isSafeInteger(r.processes) || r.processes < 1) return 'launch budget';
    if (stage === 'fresh' || stage === 'resumed') {
      if (r.turn !== undefined || phases.some((key) => r[key] !== undefined)) {
        if (r.turn !== i - 1) return 'wrong fixture turn';
        if (phases.some((key) => !Number.isFinite(r[key]) || r[key] < 0))
          return 'invalid fixture timing';
        const total = phases.reduce((sum, key) => sum + r[key], 0);
        // The observer subtracts fractional monotonic times. Tolerate sub-microsecond rounding.
        if (Math.abs(total - r.ms) > 0.001) return 'inconsistent fixture total';
      }
      if (typeof r.listed !== 'boolean') return 'listing';
      if (!Number.isFinite(r.readyMs) || r.readyMs < r.ms) return 'invalid readiness';
      if (
        r.verifiedMs !== undefined &&
        (!Number.isFinite(r.verifiedMs) || r.verifiedMs < r.readyMs)
      )
        return 'invalid verification';
    }
  }
}

export function compare(a, b) {
  for (const run of [a, b]) {
    assert.equal(run.version, 1);
    assert(/^[a-f0-9]{40}$/.test(run.revision));
    for (const hash of [run.binary, run.cli, run.engine, run.observer])
      assert(/^[a-f0-9]{64}$/.test(hash));
    assert(Number.isSafeInteger(run.planned) && run.planned > 0 && run.planned <= 1000);
    assert(Array.isArray(run.profiles) && run.profiles.length <= run.planned);
  }
  for (const key of ['planned', 'cli', 'engine', 'observer', 'environment', 'campaign'])
    assert.deepEqual(a[key], b[key], 'Incompatible ' + key);
  assert(a.campaign && a.environment);
  const invalid = [];
  const violations = [];
  const samples = {};
  const add = (name, x, y) => {
    samples[name] ??= [];
    samples[name].push([x, y]);
  };
  for (let i = 0; i < a.planned; i++) {
    const left = a.profiles[i],
      right = b.profiles[i];
    const baseline = validate(left, i, 0),
      candidate = validate(right, i, 1);
    if (
      !baseline &&
      !candidate &&
      left.rows.some((row, j) =>
        ['verifiedMs', 'turn', 'windowMs'].some(
          (key) => (row[key] === undefined) !== (right.rows[j][key] === undefined),
        ),
      )
    ) {
      invalid.push({
        pair: i + 1,
        baseline: 'different metric coverage',
        candidate: 'different metric coverage',
      });
      continue;
    }
    if (baseline || candidate) {
      invalid.push({
        pair: i + 1,
        baseline: baseline ?? 'passed',
        candidate: candidate ?? 'passed',
      });
      continue;
    }
    for (const [j, stage] of stages.entries()) {
      const x = left.rows[j],
        y = right.rows[j];
      for (const [side, row] of [
        ['baseline', x],
        ['candidate', y],
      ]) {
        if (row.processes > limits[stage] || row.listed)
          violations.push({
            pair: i + 1,
            operation: j + 1,
            stage,
            side,
            processes: row.processes,
            limit: limits[stage],
            listed: row.listed,
          });
      }
      for (const metric of [
        'ms',
        'processes',
        'readyMs',
        'verifiedMs',
        ...phases,
        ...launchMetrics,
      ]) {
        if (x[metric] !== undefined) add(stage + '.' + metric, x[metric], y[metric]);
      }
      if (x.readyMs !== undefined)
        add(stage + '.visibleToReadyMs', x.readyMs - x.ms, y.readyMs - y.ms);
    }
  }
  const metadata = ({ revision, binary, profiles, toolchain }) => ({
    revision,
    binary,
    toolchain,
    load: profiles.map((p) => p?.load),
  });
  return {
    version: 1,
    planned: a.planned,
    campaign: a.campaign,
    environment: a.environment,
    cli: a.cli,
    engine: a.engine,
    observer: a.observer,
    baseline: metadata(a),
    candidate: metadata(b),
    invalid,
    violations,
    metrics: Object.fromEntries(
      Object.entries(samples).map(([key, pairs]) => [key, paired(pairs)]),
    ),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [a, b] = process.argv.slice(2).map((file) => JSON.parse(readFileSync(file, 'utf8')));
  const report = compare(a, b);
  console.log(JSON.stringify(report, null, 2));
  if (report.invalid.length || report.violations.length) process.exitCode = 1;
}
