// The one road out of this page. Every request to BNB Chain goes through `send` or `getUrl`.
// `record` keeps the log, which also lists the few requests that go direct on purpose.

const MAX_IN_FLIGHT = 4;
const REQUEST_TIMEOUT_MS = 30_000;
const SETUP_TIMEOUT_MS = 15_000; // a working gateway needs 4 to 10 seconds
const PROBE_TIMEOUT_MS = 20_000;
export const ATTEMPTS = 5;
// The client's own defaults. Set here so the report can name them. Both are asked through the mixnet.
export const DNS_SERVERS = ['https://9.9.9.9/dns-query', 'https://1.1.1.1/dns-query'];

const PROBE = {
  url: 'https://bsc-dataseed.bnbchain.org',
  init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' },
};

export const wire = new EventTarget();
export const requests = [];
export const status = { state: 'off', attempt: 0, setupMs: null, error: null };

let tunnel = null; // a promise for { frame, mixnet, identity }
let nextId = 1;
let inFlight = 0;
const waiting = [];

function setStatus(change) {
  Object.assign(status, change);
  wire.dispatchEvent(new Event('status'));
}

function within(ms, work, message) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

function discard({ frame, identity }) {
  frame.remove(); // ends the client's worker and closes its connections
  indexedDB.deleteDatabase(`wasm-client-storage-${identity}`);
}

async function open() {
  // The client saves its gateway and keys under this name. A new name every time means a dead gateway
  // isn't picked again, and a gateway can't recognise a returning visitor by key.
  const identity = `fogline-${crypto.randomUUID()}`;
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.src = 'client.html';
  const candidate = { frame, identity };
  try {
    const loaded = new Promise((done) => frame.addEventListener('load', done, { once: true }));
    document.body.append(frame);
    await loaded;
    candidate.mixnet = frame.contentWindow.mixnet;
    if (!candidate.mixnet) throw new Error('The mixnet client did not load.');
    const setup = candidate.mixnet.setup({ forceTls: true, clientId: identity, dohEndpoints: DNS_SERVERS });
    await within(SETUP_TIMEOUT_MS, setup, 'The gateway did not answer in time.');
    // Some exits accept the connection and then send nothing back, so ask for something real.
    await record('exit test', PROBE.url, async () => {
      const response = await within(PROBE_TIMEOUT_MS, candidate.mixnet.fetch(PROBE.url, PROBE.init), 'The exit did not answer in time.');
      if ((await response.json()).result !== '0x38') throw new Error('The exit returned a wrong answer.');
    });
    return candidate;
  } catch (error) {
    discard(candidate);
    throw error;
  }
}

async function start() {
  const started = performance.now();
  for (let attempt = 1; ; attempt += 1) {
    setStatus({ state: 'connecting', attempt, error: null });
    try {
      const ready = await open();
      setStatus({ state: 'ready', setupMs: Math.round(performance.now() - started) });
      return ready;
    } catch (error) {
      if (attempt < ATTEMPTS) continue;
      tunnel = null; // the next request may try again
      setStatus({ state: 'failed', error: error.message });
      throw new Error("Couldn't reach the mixnet. Nothing was sent. Try again in a minute.", { cause: error });
    }
  }
}

// One tunnel, shared by every caller.
export function connect() {
  tunnel ??= start();
  return tunnel;
}

async function isDead({ mixnet }) {
  const { state } = await mixnet.state();
  return state === 'failed' || state === 'shutdown';
}

// Runs a request, and once more on a new tunnel if the old one died under it. Repeating is safe:
// everything Fogline sends is a read, or a signed transaction the network accepts only once.
async function through(run) {
  const used = connect();
  const current = await used;
  try {
    return await run(current.mixnet);
  } catch (error) {
    if (!await isDead(current)) throw error;
    if (tunnel === used) { // the first request to notice replaces it for all
      tunnel = null;
      discard(current);
    }
    return run((await connect()).mixnet);
  }
}

// A few requests at a time: each new connection costs a full handshake through the mixnet.
async function slot(run) {
  if (inFlight >= MAX_IN_FLIGHT) await new Promise((resolve) => waiting.push(resolve));
  inFlight += 1;
  try {
    return await run();
  } finally {
    inFlight -= 1;
    waiting.shift()?.();
  }
}

// Names a request by what it asks for, so the log shows the real traffic and not our intentions.
export function describe(body, fallback = 'request') {
  if (!body) return fallback;
  try {
    const parsed = JSON.parse(typeof body === 'string' ? body : new TextDecoder().decode(body));
    const methods = (Array.isArray(parsed) ? parsed : [parsed]).map((call) => call.method);
    return [...new Set(methods)].join(' + ');
  } catch {
    return fallback;
  }
}

export async function record(flow, url, run, route = 'mixnet') {
  const entry = { id: nextId++, flow, host: new URL(url).host, route, state: 'sending', ms: null, at: Date.now() };
  requests.push(entry);
  wire.dispatchEvent(new CustomEvent('request', { detail: entry }));
  const started = performance.now();
  try {
    const result = await run();
    entry.state = 'answered';
    return result;
  } catch (error) {
    entry.state = 'failed';
    entry.error = error?.message ?? String(error);
    throw error;
  } finally {
    entry.ms = Math.round(performance.now() - started);
    wire.dispatchEvent(new CustomEvent('request', { detail: entry }));
  }
}

export function send(flow, url, init = {}) {
  return slot(() => through((mixnet) => record(flow, url,
    () => mixnet.fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }))));
}

// For ethers: set as the `getUrlFunc` of a FetchRequest.
export function getUrl(request, cancel) {
  return slot(() => through((mixnet) => record(describe(request.body), request.url, () => mixnet.getUrl(request, cancel))));
}

// Direct connections the guard stopped inside the client's frame. There should never be any.
export async function clientLeaks() {
  if (!tunnel) return [];
  return (await tunnel).frame.contentWindow.foglineGuard.leaks();
}
