// Runs the Routing Report. Follows the four parts and the checklist in Nym's developer docs:
// https://nym.com/docs/developers/routing-report
import { NETWORKS, portfolioCall } from './chain.js';
import { DNS_SERVERS, clientLeaks, connect, record, requests, send, status } from './tunnel.js';

export const RUNS = 3;
const ECHO_SERVICES = ['https://api.ipify.org', 'https://icanhazip.com'];
const IP = /^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-f]*:[0-9a-f:.]+$/i;
const JSON_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json' };
// A public address with no link to the person running the report: the PancakeSwap USDT / WBNB pool.
const SAMPLE_ACCOUNT = NETWORKS[56].pricePair;

export const CLEARNET_FLOWS = [
  { flow: 'List of Nym nodes', host: 'validator.nymtech.net', reason: 'The client needs this list before it can use the mixnet. The report reads it again to confirm the exit.' },
  { flow: 'Entry gateway', host: 'a Nym gateway, chosen at start', reason: 'This connection carries the mixnet packets. The gateway sees your IP address, not where your requests go.' },
];
const BASELINE_FLOW = { flow: 'Comparison requests', host: 'the echo service and the timed BNB Chain nodes', reason: 'Sent only when you ask for the comparison, from a separate frame that is removed afterwards.' };

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return Math.round(sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2);
}

const rpc = (method, params) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });

export function latencyFlows() {
  const bsc = NETWORKS[56];
  const testnet = NETWORKS[97];
  return [
    { name: 'BSC: latest block', url: bsc.rpc[0], body: rpc('eth_blockNumber', []) },
    { name: 'BSC: all balances and BNB price', url: bsc.rpc[0], body: rpc('eth_call', [portfolioCall(bsc, SAMPLE_ACCOUNT), 'latest']) },
    { name: 'BSC Testnet: gas price', url: testnet.rpc[0], body: rpc('eth_gasPrice', []) },
    { name: 'BSC Testnet: account nonce', url: testnet.rpc[0], body: rpc('eth_getTransactionCount', [SAMPLE_ACCOUNT, 'pending']) },
  ];
}

const readIp = (text) => {
  const ip = text.trim();
  if (!IP.test(ip)) throw new Error('The echo service did not return an IP address.');
  return ip;
};

function checkRpc(text) {
  const answer = JSON.parse(text);
  if (answer.error || answer.result === undefined) throw new Error(answer.error?.message ?? 'The node sent no result.');
}

// The only code that talks to the internet directly. It lives in its own frame, with its own
// policy, and exists only while a comparison runs.
async function openBaseline() {
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.src = 'baseline.html';
  const loaded = new Promise((done) => frame.addEventListener('load', done, { once: true }));
  document.body.append(frame);
  await loaded;
  let next = 1;
  return {
    get: (url, init) => record('comparison', url, () => new Promise((resolve, reject) => {
      const id = next++;
      const onMessage = ({ origin, source, data }) => {
        if (origin !== location.origin || source !== frame.contentWindow || data.id !== id) return;
        window.removeEventListener('message', onMessage);
        if (data.error) reject(new Error(data.error)); else resolve(data);
      };
      window.addEventListener('message', onMessage);
      frame.contentWindow.postMessage({ id, url, init }, location.origin);
    }), 'clearnet'),
    close: () => frame.remove(),
  };
}

// Is this address one that Nym itself lists for an exit node?
async function findExit(ip) {
  const url = `https://${window.foglineGuard.topologyHost}/api/v1/nym-nodes/described`;
  const response = await record('exit check', url, () => fetch(url, { signal: AbortSignal.timeout(20_000) }), 'clearnet');
  if (!response.ok) throw new Error(`The node list returned HTTP ${response.status}.`);
  const { data } = await response.json();
  const exits = data.filter(({ description }) => description.declared_role.exit_ipr);
  const match = exits.find(({ description }) => description.host_information.ip_address.includes(ip));
  return { listed: Boolean(match), country: match?.description.auxiliary_details?.location ?? null, exits: exits.length };
}

async function timed(run) {
  const started = performance.now();
  await run();
  return performance.now() - started;
}

export async function run({ compare, progress = () => {} }) {
  await connect(); // without a tunnel there is nothing to measure
  const report = { tool: 'Fogline', at: new Date().toISOString(), browser: navigator.userAgent, compared: compare };
  const baseline = compare ? await openBaseline() : null;
  try {
    progress('Asking an echo service for your address…');
    let echo;
    for (const service of ECHO_SERVICES) {
      try {
        const viaMixnet = readIp(await (await send('source IP check', service)).text());
        const direct = baseline ? readIp((await baseline.get(service)).text) : null;
        echo = { service, viaMixnet, differs: direct ? direct !== viaMixnet : null };
        break;
      } catch (error) { echo = { service, error: error.message }; }
    }
    if (echo.viaMixnet) {
      progress('Looking for that address in the list of Nym exits…');
      try { echo.exit = await findExit(echo.viaMixnet); } catch (error) { echo.exit = { error: error.message }; }
    }
    report.source = echo;

    report.latency = [];
    for (const { name, url, body } of latencyFlows()) {
      const init = { method: 'POST', headers: JSON_HEADERS, body };
      const row = { name, host: new URL(url).host, mixnet: [], direct: [], errors: [] };
      for (let index = 1; index <= RUNS; index += 1) {
        progress(`${name}, run ${index} of ${RUNS}…`);
        try {
          row.mixnet.push(await timed(async () => checkRpc(await (await send(name, url, init)).text())));
          if (baseline) {
            const direct = await baseline.get(url, init);
            checkRpc(direct.text);
            row.direct.push(direct.ms);
          }
        } catch (error) { row.errors.push(error.message); }
      }
      report.latency.push({ name, host: row.host, mixnetMs: median(row.mixnet), directMs: median(row.direct), runs: row.mixnet.length, errors: row.errors });
    }
  } finally {
    baseline?.close();
  }

  progress('Trying to get around the mixnet…');
  report.bypass = { attempts: await window.foglineGuard.selfTest(NETWORKS[56].rpc[0]), leaks: [...window.foglineGuard.leaks(), ...await clientLeaks()] };
  report.setupMs = status.setupMs;
  report.connectAttempts = status.attempt;
  report.flows = {
    mixnet: summarise(requests.filter(({ route }) => route === 'mixnet')),
    clearnet: compare ? [...CLEARNET_FLOWS, { ...BASELINE_FLOW, sent: requests.filter(({ flow }) => flow === 'comparison').length }] : CLEARNET_FLOWS,
  };
  report.results = judge(report);
  return report;
}

export function summarise(entries) {
  const rows = new Map();
  for (const { flow, host, state } of entries) {
    const key = `${flow}\n${host}`;
    const row = rows.get(key) ?? { flow, host, sent: 0, failed: 0 };
    row.sent += 1;
    if (state === 'failed') row.failed += 1;
    rows.set(key, row);
  }
  return [...rows.values()];
}

// 'pass', 'fail', or 'not measured' when the person left the comparison out.
export function judge({ source, bypass, latency, compared }) {
  const verdict = (ok) => (ok ? 'pass' : 'fail');
  return {
    exit: source.exit?.listed === undefined ? 'not measured' : verdict(source.exit.listed),
    sourceIp: source.error ? 'fail' : compared ? verdict(source.differs) : 'not measured',
    bypass: verdict(bypass.attempts.every(({ ok }) => ok) && bypass.leaks.length === 0),
    latency: verdict(latency.length >= 3 && latency.every(({ mixnetMs, directMs }) => mixnetMs !== null && (!compared || directMs !== null))),
  };
}

const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`,
  ...rows.map((row) => `| ${row.map((cell) => String(cell).replaceAll('|', '\\|').replaceAll('\n', ' ')).join(' | ')} |`)].join('\n');

// Never includes the direct IP address: the report is meant to be shared.
export function toMarkdown(report) {
  const { source, latency, bypass, flows, results } = report;
  const ms = (value) => (value === null ? 'not measured' : `${value} ms`);
  const exit = source.exit;
  return `# Routing Report: Fogline

Run on ${report.at} in ${report.browser}.
The mixnet was ready after ${ms(report.setupMs)}, on attempt ${report.connectAttempts}.

## 1. Outbound flows

${table(['Flow', 'Host', 'Route', 'Sent', 'Failed', 'Reason for clearnet'], [
    ...flows.mixnet.map((row) => [row.flow, row.host, 'mixnet', row.sent, row.failed, '']),
    ['DNS lookups for these hosts', DNS_SERVERS.map((server) => new URL(server).host).join(' or '), 'mixnet', 'not counted', '', ''],
    ...flows.clearnet.map((row) => [row.flow, row.host, 'clearnet', row.sent ?? 'not counted', '', row.reason]),
  ])}

Counts come from the log of requests the page really sent. The mixnet client makes the uncounted ones itself.

## 2. Source IP seen by an echo service

${source.error ? `The check failed: ${source.error}` : table(['Path', `Address seen by ${source.service}`], [
    ['Mixnet', source.viaMixnet],
    ['Direct', source.differs === null ? 'not measured' : source.differs ? 'a different address, left out of this report' : 'the same address'],
  ])}

- Addresses differ: **${results.sourceIp}**
- Mixnet address belongs to a listed Nym exit: **${results.exit}**${exit?.listed ? ` (${exit.country ? `node in ${exit.country}, ` : ''}one of ${exit.exits} exits)` : exit?.error ? ` (${exit.error})` : ''}

## 3. Bypass check

Fogline tried to reach a BNB Chain node directly in ${bypass.attempts.length} ways.

${table(['Attempt', 'Stopped by', 'Result'], bypass.attempts.map((row) => [row.path, row.by, row.ok ? 'blocked' : 'NOT BLOCKED']))}

- Unexpected direct requests during this session: ${bypass.leaks.length}${bypass.leaks.length ? ` (${bypass.leaks.map((leak) => `${leak.api} to ${leak.host}`).join(', ')})` : ''}
- Result: **${results.bypass}**

Limits: the page itself can't open a \`wss:\` connection. The mixnet client, in its own frame, can open one to any host, because gateway addresses aren't known in advance. Browser extensions and the operating system are outside its reach.

## 4. Latency, median of the runs that got an answer

${table(['Flow', 'Mixnet', 'Direct', 'Runs answered'], latency.map((row) => [row.name, ms(row.mixnetMs), ms(row.directMs), `${row.runs} of ${RUNS}`]))}

${latency.flatMap((row) => row.errors.map((error) => `- ${row.name}: one run failed (${error})\n`)).join('')}- Result: **${results.latency}**
`;
}
