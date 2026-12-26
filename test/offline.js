// Tests that need no network. Open test/ from any static server.
import { AbiCoder, Interface, Wallet, parseEther } from '../vendor/ethers.min.js';
import { NETWORKS, inspect, portfolioCall, readPortfolio, resolve, sendCoin } from '../src/chain.js';
import { judge, latencyFlows, median, summarise, toMarkdown } from '../src/report.js';
import { describe, requests, status } from '../src/tunnel.js';

const tests = [];
const test = (name, run) => tests.push([name, run]);
const same = (actual, expected) => {
  const text = (value) => JSON.stringify(value, (_, part) => (typeof part === 'bigint' ? `${part}n` : part));
  if (text(actual) !== text(expected)) throw new Error(`expected ${text(expected)}, got ${text(actual)}`);
};
const rejects = async (run, pattern) => {
  try { await run(); } catch (error) {
    if (pattern.test(error.message)) return;
    throw new Error(`wrong error: ${error.message}`);
  }
  throw new Error('nothing was thrown');
};
const key = `0x${'11'.repeat(32)}`;
const to = '0x000000000000000000000000000000000000dEaD';

test('guard refuses direct requests in every page API and records them', async () => {
  await rejects(() => fetch('https://example.com/a'), /blocked a direct fetch/);
  await rejects(() => new WebSocket('wss://example.com'), /blocked a direct WebSocket/);
  await rejects(() => new EventSource('https://example.com'), /blocked a direct EventSource/);
  await rejects(() => new RTCPeerConnection(), /blocked a direct RTCPeerConnection/);
  await rejects(() => new XMLHttpRequest().open('GET', 'https://example.com'), /blocked a direct XMLHttpRequest/);
  same(navigator.sendBeacon('https://example.com', 'x'), false);
  same(window.foglineGuard.leaks().map(({ api }) => api), ['fetch', 'WebSocket', 'EventSource', 'RTCPeerConnection', 'XMLHttpRequest', 'sendBeacon']);
});
test('guard refuses look-alike hosts and plain http', async () => {
  await rejects(() => fetch('https://validator.nymtech.net.example.com/'), /blocked/);
  await rejects(() => fetch('http://validator.nymtech.net/'), /blocked/);
  await rejects(() => fetch('https://validator.nymtech.net@example.com/'), /blocked/);
});
test('guard refuses a Request object as well as a string', () => rejects(() => fetch(new Request('https://example.com/')), /blocked/));
test('guard lets the page read its own files', async () => same((await fetch('../icon.svg')).ok, true));

test('portfolio reads block, coin, tokens and price from one call', () => {
  const network = NETWORKS[56];
  const call = portfolioCall(network, to);
  const abi = new Interface(['function aggregate3((address target, bool allowFailure, bytes callData)[] calls) view returns ((bool success, bytes returnData)[])']);
  const [calls] = abi.decodeFunctionData('aggregate3', call.data);
  same(calls.length, 3 + network.tokens.length);
  const word = (value) => AbiCoder.defaultAbiCoder().encode(['uint256'], [value]);
  const rows = [[true, word(42)], [true, word(parseEther('1.5'))], ...network.tokens.map((_, index) => (index === 1 ? [false, '0x'] : [true, word(index)])),
    [true, AbiCoder.defaultAbiCoder().encode(['uint112', 'uint112', 'uint32'], [parseEther('1200'), parseEther('2'), 0])]];
  const read = readPortfolio(network, abi.encodeFunctionResult('aggregate3', [rows]));
  same([read.block, read.coin, read.price], [42, parseEther('1.5'), 600]);
  same(read.tokens.map(({ amount }) => amount), [0n, null, 2n, 3n, 4n, 5n, 6n]);
});
test('addresses are checked before anything is sent', async () => {
  same(await resolve(` ${to.toLowerCase()} `), { address: to, name: null });
  await rejects(() => resolve('0x000000000000000000000000000000000000DEaD'), /typo/);
  await rejects(() => resolve('alice'), /0x address or a \.bnb name/);
  same(requests.length, 0);
});
test('sending is refused on main networks', () => rejects(() => sendCoin(NETWORKS[56], new Wallet(key), to, '1'), /test networks/));
test('a signed transaction is decoded, and bad ones are refused', async () => {
  const wallet = new Wallet(key);
  const fields = { type: 0, nonce: 0, to, value: 1n, gasLimit: 21000n, gasPrice: 1n };
  const { transaction, network } = inspect(await wallet.signTransaction({ ...fields, chainId: 97 }));
  same([network.id, transaction.from, transaction.to, transaction.value], [97, wallet.address, to, 1n]);
  const foreign = await wallet.signTransaction({ ...fields, chainId: 1 });
  await rejects(() => inspect(foreign), /chain 1/);
  await rejects(() => inspect('0x1234'), /isn't a signed transaction/);
});

test('requests are named after what they really ask', () => {
  same(describe('[{"method":"eth_gasPrice"},{"method":"eth_call"},{"method":"eth_call"}]'), 'eth_gasPrice + eth_call');
  same(describe(new TextEncoder().encode('{"method":"eth_blockNumber"}')), 'eth_blockNumber');
  same(describe(null), 'request');
});
test('median ignores order and one slow run', () => {
  same([median([900, 100, 200]), median([100, 300]), median([])], [200, 200, null]);
});
test('log rows are grouped by flow and host', () => {
  same(summarise([{ flow: 'a', host: 'x', state: 'answered' }, { flow: 'a', host: 'x', state: 'failed' }, { flow: 'a', host: 'y', state: 'answered' }]),
    [{ flow: 'a', host: 'x', sent: 2, failed: 1 }, { flow: 'a', host: 'y', sent: 1, failed: 0 }]);
});

const measured = () => ({
  at: '2026-01-01T00:00:00Z', browser: 'Test', compared: true, setupMs: 9000, connectAttempts: 1,
  source: { service: 'https://api.ipify.org', viaMixnet: '198.51.100.4', differs: true, exit: { listed: true, country: 'CH', exits: 400 } },
  latency: latencyFlows().map(({ name }) => ({ name, mixnetMs: 700, directMs: 90, runs: 3, errors: [] })),
  bypass: { attempts: [{ path: 'fetch', by: 'guard', ok: true }], leaks: [] },
  flows: { mixnet: [], clearnet: [] },
});
test('a good report passes', () => same(judge(measured()), { exit: 'pass', sourceIp: 'pass', bypass: 'pass', latency: 'pass' }));
test('a report fails when the address is the same, a path is open, or a request got no answer', () => {
  const bad = measured();
  bad.source.differs = false;
  bad.source.exit.listed = false;
  bad.bypass.attempts[0].ok = false;
  bad.latency[0].mixnetMs = null;
  same(judge(bad), { exit: 'fail', sourceIp: 'fail', bypass: 'fail', latency: 'fail' });
});
test('one real leak fails the bypass check', () => {
  const leaked = measured();
  leaked.bypass.leaks.push({ api: 'fetch', host: 'example.com' });
  same(judge(leaked).bypass, 'fail');
});
test('without a comparison, the report says so and does not claim a pass', () => {
  const alone = measured();
  alone.compared = false;
  alone.source.differs = null;
  alone.source.exit = { error: 'HTTP 500' };
  alone.latency.forEach((flow) => { flow.directMs = null; });
  const results = judge(alone);
  same(results, { exit: 'not measured', sourceIp: 'not measured', bypass: 'pass', latency: 'pass' });
  same(toMarkdown({ ...alone, results }).includes('| Direct | not measured |'), true);
});
test('the tunnel stayed off during these tests', () => same([status.state, requests.length], ['off', 0]));

let failed = 0;
for (const [name, run] of tests) {
  const line = document.createElement('li');
  try { await run(); line.textContent = `ok: ${name}`; } catch (error) { failed += 1; line.textContent = `FAILED: ${name}: ${error.message}`; line.className = 'bad'; }
  document.getElementById('results').append(line);
}
document.getElementById('summary').textContent = failed ? `${failed} of ${tests.length} failed` : `All ${tests.length} passed`;
