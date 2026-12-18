export type { UpdateChannel } from './updateFeed.ts';

export async function updateReadiness(origin: string, token?: string) {
  try {
    const request = token ? (await import('../../server/loopback-fetch.ts')).loopbackFetch : fetch;
    const response = await request(origin + '/api/update-readiness', {
      headers: token ? { 'X-OpenTV-Token': token } : {},
      signal: AbortSignal.timeout(3000), redirect: 'error', cache: 'no-store',
    });
    if (!response.ok) return 'unavailable';
    const { idle } = await response.json() as { idle?: unknown };
    return idle === true ? 'idle' : idle === false ? 'busy' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}
