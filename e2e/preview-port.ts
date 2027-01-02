// A zero port asks Vite for an ephemeral listener that Playwright cannot predict.
export function readPreviewPort(name: 'COVEN_E2E_PORT' | 'COVEN_REVIEW_PORT', fallback: number) {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const port = Number(raw);
  if (!/^\d+$/u.test(raw) || port < 1 || port > 65535) {
    throw new Error(
      `${name} must be a decimal port from 1 to 65535. Unset ${name} to use ${fallback}.`,
    );
  }
  // WebKit rejects this common worktree choice even when the listener is free.
  if (port === 4190) {
    console.warn(
      `${name}=4190 is blocked by WebKit. Choose another port or unset ${name} to use ${fallback}.`,
    );
  }
  return port;
}
