import { createHash, timingSafeEqual } from 'node:crypto';

function constantTimeMatch(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  // Hash both inputs to fixed 32-byte digests so timingSafeEqual never leaks secret length.
  const providedDigest = createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

/**
 * Validates `Authorization: Bearer <secret>` or `X-Cron-Secret: <secret>` against
 * configured cron secrets using constant-time digest comparison.
 */
export function isAuthorizedCronRequest(
  request: Request,
  envKeys: string[] = ['CRON_SECRET', 'BOOKS_CRON_SECRET'],
): boolean {
  const secrets = envKeys
    .map(key => process.env[key]?.trim())
    .filter((value): value is string => Boolean(value));

  if (!secrets.length) {
    return false;
  }

  const authHeader = request.headers.get('authorization') || '';
  const bearerMatch = /^Bearer\s+(\S+)$/i.exec(authHeader);
  const bearerToken = bearerMatch?.[1]?.trim() || '';
  const xCronSecret = request.headers.get('x-cron-secret')?.trim() || '';

  const providedSecrets = [bearerToken, xCronSecret].filter(Boolean);
  if (!providedSecrets.length) {
    return false;
  }

  let matched = false;
  for (const secret of secrets) {
    for (const provided of providedSecrets) {
      if (constantTimeMatch(provided, secret)) matched = true;
    }
  }
  return matched;
}
