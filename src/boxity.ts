// Boxity's server side (docs.bloxity.io): where the API is and how this pod proves who it is.
// Boxity hosting injects BLOXITY_*; without BLOXITY_REPORT_TOKEN and BLOXITY_GAME_ID (local dev)
// everything that reports to Boxity does nothing. Read at call time, so tests can set them.
export const apiUrl = () => (process.env.BLOXITY_API_URL || "https://api.bloxity.io").replace(/\/$/, "");
export const gameSlug = () => process.env.BLOXITY_GAME_SLUG || "plant-grass-on-mars";
export const hosted = () => !!(process.env.BLOXITY_REPORT_TOKEN && process.env.BLOXITY_GAME_ID);
export const gameId = () => process.env.BLOXITY_GAME_ID || "";

const TIMEOUT_MS = 8000;

// JSON request. Never throws: null on any failure (logged).
export async function request(path: string, options: { body?: unknown; bearer?: string } = {}): Promise<any> {
  try {
    const res = await fetch(`${apiUrl()}${path}`, {
      method: options.body === undefined ? "GET" : "POST",
      headers: {
        "content-type": "application/json",
        ...(options.bearer && { authorization: `Bearer ${options.bearer}` }),
      },
      ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn(`[boxity] ${path} answered ${res.status}`);
      return null;
    }
    return await res.json();
  } catch (err) {
    console.warn(`[boxity] ${path} failed`, (err as Error).message);
    return null;
  }
}

// A request made as this game's server.
export const report = (path: string, body?: unknown) => request(path, { body, bearer: process.env.BLOXITY_REPORT_TOKEN });
