import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { pricesFor } from './lib/prices.js'

// Dev only. The browser can't call Yahoo (no CORS), and `npm run dev` does
// not run api/calendar.js, so the calendar asks here for last prices.
function devPrices() {
  return {
    name: 'dev-prices',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url || '';
        if (!url.startsWith('/__prices')) return next();
        try {
          const symbols = new URL(url, 'http://127.0.0.1').searchParams.get('symbols') || '';
          const tickers = symbols.split(',').map((s) => s.trim()).filter(Boolean);
          const map = await pricesFor(tickers);
          const prices = {};
          for (const [k, v] of map) prices[k] = v;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ prices }));
        } catch {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ prices: {} }));
        }
      });
    },
  };
}

// Dev only. `npm run dev` does not run api/ipo.js, and the S-1 reader needs no
// key — EDGAR is open — so the dev server can answer /api/ipo itself from the
// same lib the endpoint uses. Reads as Pro by default so every section can be
// looked at; IPO_DEV_PLAN=free shows what a free reader is sent.
function devIpo() {
  return {
    name: 'dev-ipo',
    apply: 'serve',
    configureServer(server) {
      const built = new Map();
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url || '', 'http://127.0.0.1');
        if (url.pathname !== '/api/ipo') return next();
        const send = (code, body) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); };
        try {
          const s1 = await server.ssrLoadModule('/lib/s1.js');
          const { gateReading } = await server.ssrLoadModule('/lib/gate.js');
          const q = url.searchParams.get('q');
          const cik = url.searchParams.get('cik');
          if (!q && !cik) {
            built.set('recent', await s1.withOffers(await s1.latestRegistrations(), built.get('recent') || []));
            return send(200, { recent: built.get('recent') });
          }
          if (!cik) return send(200, { matches: await s1.searchFilers(q) });
          const reg = await s1.getRegistration(cik);
          if (!reg) return send(404, { error: 'EDGAR has no company under that number.' });
          if (!reg.chain.length) return send(404, { error: `${reg.name} has no S-1 or F-1 on EDGAR.`, company: { cik: reg.cik, name: reg.name } });
          const key = s1.readingKey(reg.cik, reg.chain.at(-1).accNum);
          if (!built.has(key)) built.set(key, await s1.buildReading(reg));
          const reading = built.get(key);
          if (!reading) return send(502, { error: 'EDGAR did not return the filing.' });
          return send(200, gateReading(reading, process.env.IPO_DEV_PLAN !== 'free'));
        } catch (e) {
          return send(502, { error: `Could not read that filing: ${e.message}` });
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), devPrices(), devIpo()],
  server: {
    port: 3000,
  },
})
