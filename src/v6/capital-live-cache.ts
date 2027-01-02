/**
 * Capital on-demand pull channel (owner only, user directive 2026-12-29:
 * no continuous push; read only when queried).
 * Flow: owner MCP tool enqueues a request in this DO -> PC agent long-polls
 * (Bearer) -> PC reads its local read-only gateway ONLY then -> posts the
 * single requested context back -> tool returns it. Idle = no quote traffic.
 * FamilyMCP never touches this. Push ingest is retired (410).
 */
export interface CapitalCacheEnv {
  CAPITAL_CACHE?: DurableObjectNamespace;
  CAPITAL_GATEWAY_TOKEN?: string;
}
const MAX_BODY = 2_000_000;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function authorized(request: Request, env: CapitalCacheEnv): boolean {
  const auth = request.headers.get("authorization") || "";
  return !!env.CAPITAL_GATEWAY_TOKEN && auth.startsWith("Bearer ")
    && timingSafeEqual(auth.slice(7).trim(), env.CAPITAL_GATEWAY_TOKEN.trim());
}

export class CapitalLiveCache {
  private state: DurableObjectState;
  constructor(state: DurableObjectState) { this.state = state; }
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const s = this.state.storage;
    if (request.method === "PUT" && url.pathname === "/request") {
      const body = await request.text();
      if (body.length > 4096) return new Response("too large", { status: 413 });
      const req = JSON.parse(body);
      await s.put(`req:${req.id}`, body);
      const q = (await s.get<string[]>("queue")) || [];
      q.push(req.id); await s.put("queue", q.slice(-20));
      return Response.json({ ok: true });
    }
    if (request.method === "GET" && url.pathname === "/next") {
      const waitMs = Math.min(25000, Math.max(0, Number(url.searchParams.get("wait") || 0)));
      const deadline = Date.now() + waitMs;
      for (;;) {
        const q = (await s.get<string[]>("queue")) || [];
        while (q.length) {
          const id = q.shift()!;
          const body = await s.get<string>(`req:${id}`);
          await s.put("queue", q);
          if (body) {
            const req = JSON.parse(body);
            if (Date.now() - req.created_at < 60000)
              return new Response(body, { headers: { "content-type": "application/json" } });
            await s.delete(`req:${id}`);
          }
        }
        if (Date.now() >= deadline) return new Response(null, { status: 204 });
        await sleep(400);
      }
    }
    if (request.method === "PUT" && url.pathname === "/result") {
      const body = await request.text();
      if (body.length > MAX_BODY) return new Response("too large", { status: 413 });
      const { id } = JSON.parse(body);
      await s.put(`res:${id}`, body);
      await s.delete(`req:${id}`);
      return Response.json({ ok: true });
    }
    if (request.method === "GET" && url.pathname === "/result") {
      const body = await s.get<string>(`res:${url.searchParams.get("id")}`);
      if (!body) return Response.json({ ok: false }, { status: 404 });
      await s.delete(`res:${url.searchParams.get("id")}`);
      return new Response(body, { headers: { "content-type": "application/json" } });
    }
    return new Response("not found", { status: 404 });
  }
}

function stub(env: CapitalCacheEnv) {
  return env.CAPITAL_CACHE!.get(env.CAPITAL_CACHE!.idFromName("owner"));
}

/** PC agent endpoints (Bearer). Quotes move only in response to a request. */
export async function handleCapitalPull(request: Request, env: CapitalCacheEnv): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/capital/ingest")
    return Response.json({ ok: false, error: "push retired; on-demand pull only" }, { status: 410 });
  if (!env.CAPITAL_CACHE || !env.CAPITAL_GATEWAY_TOKEN)
    return Response.json({ ok: false, error: "capital channel not configured" }, { status: 503 });
  if (!authorized(request, env))
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  // Private Muse space (owner only, not shared): same on-demand pull as the
  // MCP tool, Bearer-protected with the same channel token. The space stores
  // the token server-side (entered by the owner); family never uses this.
  if (url.pathname === "/capital/query" && request.method === "POST") {
    let body: any;
    try { body = await request.json(); } catch {
      return Response.json({ ok: false, error: "invalid json" }, { status: 400 }); }
    const symbol = String(body?.symbol || "");
    if (!/^(\d{4,6}|TXF|TX(0[1-9]|1[0-2]))$/.test(symbol))
      return Response.json({ ok: false, error: "invalid symbol" }, { status: 400 });
    const date = body?.date ? String(body.date) : undefined;
    if (date && !/^\d{8}$/.test(date))
      return Response.json({ ok: false, error: "invalid date" }, { status: 400 });
    const limit = body?.limit === undefined ? undefined
      : Math.max(1, Math.min(1000, Math.trunc(Number(body.limit)) || 1));
    const cursor = body?.cursor === undefined ? undefined
      : Math.max(0, Math.trunc(Number(body.cursor)) || 0);
    const offset = body?.offset === undefined ? undefined
      : Math.max(0, Math.trunc(Number(body.offset)) || 0);
    // Two-way subscription sync (2026-12-30): only an explicit flag from
    // the owner's private space changes the PC live set; a plain query
    // (preview) never subscribes. Bearer-authorized above; family never
    // reaches this route.
    const subscribe = body?.subscribe === true;
    const unsubscribe = body?.unsubscribe === true;
    if (subscribe && unsubscribe)
      return Response.json({ ok: false, error: "subscribe and unsubscribe are mutually exclusive" }, { status: 400 });
    const ctx = await requestCapitalContext(env, symbol, date, limit, 28000, cursor, offset,
      subscribe || undefined, unsubscribe || undefined);
    if (!ctx) return Response.json({
      contract: "capital.live.v1", symbol, status: "unavailable", is_realtime: false,
      source: "capital-sidecar-v2 (quant PC)",
      notes: ["PC pull agent did not answer in time (agent offline or gateway down)"],
      data: null, transport: "on_demand_pull",
    });
    if (ctx.contract !== "capital.live.v1"
        || !(ctx.symbol === symbol || (symbol === "TXF" && /^TX(0[1-9]|1[0-2])$/.test(ctx.symbol)))
        || typeof ctx.status !== "string" || typeof ctx.is_realtime !== "boolean")
      return Response.json({ ok: false, error: "inconsistent pull contract fields" }, { status: 502 });
    return Response.json({ ...ctx, transport: "on_demand_pull" });
  }
  if (url.pathname === "/capital/pull/next" && request.method === "GET") {
    const wait = url.searchParams.get("wait") || "25";
    return stub(env).fetch(`https://cache/next?wait=${Number(wait) * 1000}`);
  }
  if (url.pathname === "/capital/pull/result" && request.method === "POST") {
    const text = await request.text();
    if (text.length > MAX_BODY) return Response.json({ ok: false, error: "too large" }, { status: 413 });
    let body: any;
    try { body = JSON.parse(text); } catch { return Response.json({ ok: false, error: "invalid json" }, { status: 400 }); }
    if (!body?.id || body?.context?.contract !== "capital.live.v1")
      return Response.json({ ok: false, error: "invalid contract" }, { status: 400 });
    return stub(env).fetch("https://cache/result", { method: "PUT", body: text });
  }
  return Response.json({ ok: false, error: "not found" }, { status: 404 });
}

/** Tool side: enqueue one request, wait for the PC agent's single reply. */
export async function requestCapitalContext(env: CapitalCacheEnv, symbol: string,
    date?: string, limit?: number, timeoutMs = 28000, cursor?: number, offset?: number,
    subscribe?: boolean, unsubscribe?: boolean): Promise<any | null> {
  if (!env.CAPITAL_CACHE || !env.CAPITAL_GATEWAY_TOKEN) return null;
  const id = crypto.randomUUID();
  const req = { id, symbol, date: date ?? null, limit: limit ?? null, cursor: cursor ?? null, offset: offset ?? null,
    subscribe: subscribe === true, unsubscribe: unsubscribe === true,
    scope: "owner", created_at: Date.now() };
  const put = await stub(env).fetch("https://cache/request",
    { method: "PUT", body: JSON.stringify(req) });
  if (!put.ok) return null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await stub(env).fetch(`https://cache/result?id=${id}`);
    if (res.ok) { const body: any = await res.json(); return body.context ?? null; }
    await sleep(500);
  }
  return null;
}
