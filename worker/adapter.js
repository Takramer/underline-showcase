// Runs a Vercel-style handler — `(req, res) => …` — inside a Cloudflare Worker.
//
// The endpoints in api/ were written for Vercel's Node runtime: they read
// req.method / req.headers / req.query / req.body and answer through
// res.status().json(). A Worker speaks the web standard instead: it is handed
// a Request and must return a Response. This file is the plug adapter between
// the two, so the same endpoint files run on both hosts while the move is in
// progress and nothing has to be cut over in one go.
//
// What it guarantees, because the endpoints rely on each:
//   - headers are a plain lower-cased object, as Node gives them
//   - `x-real-ip` is the caller's address as CLOUDFLARE saw it. The rate
//     limiter keys anonymous callers on that header; a value sent by the
//     client is discarded, or a free brief could be minted per request by
//     lying about it.
//   - a JSON body arrives parsed in req.body; an endpoint marked `raw` (the
//     Stripe webhook, which verifies a signature over the exact bytes) gets
//     the untouched bytes by iterating the request instead
//   - the response is sent when the handler answers, and whatever the handler
//     does after that (a cache write it did not wait for) is kept alive with
//     ctx.waitUntil rather than cut off

const JSON_TYPE = /^application\/(.+\+)?json/i;

export async function runHandler(handler, request, ctx, { raw = false, selfFetch } = {}) {
  const url = new URL(request.url);

  const headers = {};
  for (const [k, v] of request.headers) headers[k.toLowerCase()] = v;
  delete headers['x-forwarded-for'];
  headers['x-real-ip'] = request.headers.get('cf-connecting-ip') || '127.0.0.1';
  headers.host = url.host;

  const query = {};
  for (const [k, v] of url.searchParams) query[k] = v;

  let bytes = null;
  let body;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    bytes = new Uint8Array(await request.arrayBuffer());
    if (!raw && bytes.length) {
      const text = new TextDecoder().decode(bytes);
      if (JSON_TYPE.test(headers['content-type'] || '')) {
        try { body = JSON.parse(text); } catch {
          return Response.json({ error: 'Invalid JSON body.' }, { status: 400 });
        }
      } else {
        body = text;
      }
    }
  }

  const req = {
    method: request.method,
    url: url.pathname + url.search,
    headers,
    query,
    body,
    // In-process call to another endpoint of this same Worker. The nightly
    // cron uses it: a Worker fetching its own public address is not
    // guaranteed to reach itself.
    selfFetch,
    async *[Symbol.asyncIterator]() { if (bytes) yield Buffer.from(bytes); },
  };

  let status = 200;
  const out = new Headers();
  let settle;
  const answered = new Promise((resolve) => { settle = resolve; });
  let sent = false;
  const finish = (payload, type) => {
    if (sent) return res;
    sent = true;
    if (type && !out.has('content-type')) out.set('content-type', type);
    // 204 and 304 may not carry a body; Response throws if given one.
    settle(new Response(status === 204 || status === 304 ? null : payload, { status, headers: out }));
    return res;
  };
  const res = {
    status(code) { status = code; return res; },
    setHeader(name, value) { out.set(name, Array.isArray(value) ? value.join(', ') : String(value)); return res; },
    getHeader(name) { return out.get(name); },
    json(data) { return finish(JSON.stringify(data), 'application/json; charset=utf-8'); },
    send(data) {
      if (data != null && typeof data === 'object' && !(data instanceof Uint8Array)) return res.json(data);
      return finish(data ?? null, typeof data === 'string' ? 'text/plain; charset=utf-8' : undefined);
    },
    end(data) { return finish(data ?? null); },
  };

  const work = Promise.resolve()
    .then(() => handler(req, res))
    .catch((err) => {
      console.error(JSON.stringify({ at: 'worker.handler', path: url.pathname, error: String(err?.stack || err) }));
      if (!sent) { status = 500; res.json({ error: 'Something went wrong on our side. Try again in a minute.' }); }
    })
    // A handler that returns without answering would hang the request forever.
    .then(() => { if (!sent) { status = 204; finish(null); } });
  ctx.waitUntil(work);

  return answered;
}
