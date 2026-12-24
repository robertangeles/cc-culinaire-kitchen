/**
 * The only database a suite that writes fixtures may connect to: the throwaway `culinaire_it`
 * on this machine, as created by CI and scripts/localIntegrationDb.sh. `.env` is never read.
 *
 * @returns A connection string rebuilt from the checked parts, so query parameters or host
 * lists cannot redirect the driver, or null when the target is not allowed.
 */
export function disposableTestDbUrl(env: Record<string, string | undefined>): string | null {
  if (env.TENANT_IT !== "1") return null;
  if (env.NODE_ENV === "production" || env.APP_ENV?.toLowerCase() === "prod") return null;

  let url: URL;
  try {
    url = new URL(env.DATABASE_URL ?? "");
  } catch {
    return null;
  }

  const allowed =
    ["postgres:", "postgresql:"].includes(url.protocol) &&
    ["127.0.0.1", "localhost"].includes(url.hostname) &&
    url.port !== "" &&
    url.username !== "" &&
    url.pathname === "/culinaire_it" &&
    !url.search &&
    !url.hash;
  if (!allowed) return null;

  const password = url.password ? `:${url.password}` : "";
  return `postgresql://${url.username}${password}@${url.hostname}:${url.port}/culinaire_it`;
}
