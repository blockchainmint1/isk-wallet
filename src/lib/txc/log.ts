// Dev-only error logger. Stripped in production builds.
export function devError(...args: unknown[]) {
  if (import.meta.env.DEV) {
    // eslint-disable-next-line no-console
    console.error(...args);
  }
}
