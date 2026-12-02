import { vi } from "vitest";

type Reply = { status?: number; body?: unknown } | "network";

/** Sustituye `fetch` por una cola de respuestas y registra cada llamada. */
export function stubFetch(...replies: Reply[]) {
  const calls: { url: string; init: RequestInit; body: unknown }[] = [];
  const queue = [...replies];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    let body: unknown = init.body;
    if (typeof init.body === "string") { try { body = JSON.parse(init.body); } catch { body = init.body; } }
    if (init.body instanceof URLSearchParams) body = Object.fromEntries(init.body);
    calls.push({ url: String(url), init, body });
    const reply = queue.shift() ?? "network";
    if (reply === "network") throw new TypeError("fetch failed");
    const payload = reply.body === undefined ? "" : typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body);
    return new Response(payload, { status: reply.status ?? 200 });
  }));
  return calls;
}
