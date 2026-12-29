import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// Shell builtins only. Adding a helper process would bias the launch benchmark.
export function instrument(source, destination, kind) {
  assert(kind === 'cli' || kind === 'engine');
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, `${destination}.real`);
  writeFileSync(
    destination,
    `#!/bin/sh
category='${kind} other'
case "$1" in
  --version) category='${kind} version' ;;
  run) category='${kind} run' ;;
  engine) category='${kind} engine' ;;
  familiars) category='${kind} familiars' ;;
  sessions)
    category='${kind} sessions'
    if [ "$2" = show ]; then category='${kind} sessions show'; fi
    for arg do
      case "$arg" in
        --) break ;;
        --all) category='${kind} sessions --all'; break ;;
      esac
    done ;;
esac
printf '%s\\n' "$category" >> "$HOME/launches" || exit 1
exec "$0.real" "$@"
`,
    { mode: 0o700 },
  );
}
