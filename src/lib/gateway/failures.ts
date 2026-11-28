// Failed fetches are remembered in cache.db so they are not tried again at
// once: after a failure the same fetch waits 1 hour, then 2, 4 and so on, up to
// a week (policy.retryDelayMs).

import { exec } from '../db';
import { retryDelayMs } from './policy';

export async function recordFailure(source: string, key: string, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  const [row] = await exec<{ attempts: number }>('SELECT attempts FROM cache.fetch_failure WHERE source = ? AND key = ?', [source, key]);
  const attempts = (row?.attempts ?? 0) + 1;
  await exec(
    `INSERT INTO cache.fetch_failure (source, key, attempts, retry_after, last_error) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (source, key) DO UPDATE SET attempts = excluded.attempts, retry_after = excluded.retry_after, last_error = excluded.last_error`,
    [source, key, attempts, Date.now() + retryDelayMs(attempts), message],
  );
}

export async function clearFailure(source: string, key: string): Promise<void> {
  await exec('DELETE FROM cache.fetch_failure WHERE source = ? AND key = ?', [source, key]);
}
