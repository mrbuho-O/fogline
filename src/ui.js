import { Wallet, formatUnits } from '../vendor/ethers.min.js';
import { NETWORKS, broadcast, inspect, portfolio, receipt, resolve, sendCoin } from './chain.js';
import { CLEARNET_FLOWS, RUNS, run as runReport, toMarkdown } from './report.js';
import { ATTEMPTS, connect, requests, status, wire } from './tunnel.js';

const $ = (id) => document.getElementById(id);
const KEY = 'fogline-test-key';

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
const row = (...cells) => { const line = element('tr'); line.append(...cells); return line; };
const say = (id, text, bad = false) => { $(id).textContent = text; $(id).classList.toggle('bad', bad); };
const amount = (value, decimals = 18) => {
  const number = Number(formatUnits(value, decimals));
  if (number > 0 && number < 0.000001) return 'under 0.000001';
  return number.toLocaleString('en-US', { maximumFractionDigits: 6 });
};
const seconds = (ms) => (ms === null ? 'not measured' : `${(ms / 1000).toFixed(ms < 1000 ? 2 : 1)} s`);

function explain(error) {
  if (error?.code === 'INSUFFICIENT_FUNDS' || /insufficient funds/i.test(error?.message ?? '')) return "This address doesn't have enough BNB for the amount and the fee.";
  if (error?.code === 'INVALID_ARGUMENT') return 'Enter the amount as a number, such as 0.01.';
  return error?.info?.error?.message ?? error?.error?.message ?? error?.shortMessage ?? error?.message ?? String(error);
}

// One action at a time per form, with errors shown next to it.
function action(target, event, messageId, work) {
  target.addEventListener(event, async (occurrence) => {
    occurrence.preventDefault();
    const button = occurrence.submitter ?? target.querySelector?.('button') ?? target;
    if (button.disabled) return;
    button.disabled = true;
    try { await work(); } catch (error) { say(messageId, explain(error), true); } finally { button.disabled = false; }
  });
}

// Network
for (const network of Object.values(NETWORKS)) {
  const option = element('option', network.name);
  option.value = network.id;
  $('network').append(option);
}
const network = () => NETWORKS[$('network').value];

// Connection
const STATES = { off: 'Not connected', connecting: 'Connecting to the mixnet…', ready: 'Connected through the mixnet', failed: 'Connection failed' };
wire.addEventListener('status', () => {
  $('status').textContent = STATES[status.state];
  $('status').dataset.state = $('route').dataset.state = status.state;
  $('connect').hidden = !['off', 'failed'].includes(status.state);
  if (status.state === 'connecting') {
    $('connect-note').textContent = status.attempt === 1 ? 'Setting up encrypted paths. This takes about 10 seconds.' : `That path didn't work. Trying another one (attempt ${status.attempt} of ${ATTEMPTS}).`;
    if (!$('requests').children.length) for (const { flow, host } of CLEARNET_FLOWS) logLine({ flow, host, route: 'clearnet', state: 'needed to connect' });
  }
  if (status.state === 'ready') $('connect-note').textContent = `Connected in ${seconds(status.setupMs)}.`;
  if (status.state === 'failed') $('connect-note').textContent = `${ATTEMPTS} paths failed. Nothing was sent directly. Try again in a minute.`;
});
$('connect').addEventListener('click', () => connect().catch(() => {}));

// Request log
const lines = new Map();
function logLine({ id, flow, host, route, state, ms }) {
  let line = lines.get(id);
  if (!line) {
    line = element('li');
    $('requests').prepend(line);
    if (id) lines.set(id, line);
  }
  const time = ms ? `, ${seconds(ms)}` : '';
  line.dataset.route = route;
  line.dataset.state = state;
  line.replaceChildren(element('strong', flow), element('span', host, 'mono'), element('span', `${route}, ${state}${time}`, 'note'));
}
wire.addEventListener('request', ({ detail }) => {
  logLine(detail);
  $('route').classList.toggle('busy', requests.some(({ state }) => state === 'sending'));
});
window.addEventListener('fogline:blocked', () => {
  const leaks = window.foglineGuard.leaks();
  if (!leaks.length) return;
  $('leaks').textContent = `Blocked ${leaks.length} unplanned direct ${leaks.length === 1 ? 'request' : 'requests'}: ${leaks.map(({ host }) => host).join(', ')}`;
  $('leaks').classList.add('bad');
});

// Balances
async function show(address, name) {
  const chosen = network();
  const { block, coin, tokens, price } = await portfolio(chosen, address);
  if (chosen !== network()) return;
  const dollars = (value) => (value === null ? '' : value.toLocaleString('en-US', { style: 'currency', currency: 'USD' }));
  const asset = (symbol, value, worth) => row(element('td', symbol), element('td', value, 'number'), element('td', dollars(worth), 'number'));
  const coins = Number(formatUnits(coin, 18));
  const held = tokens.filter((token) => token.amount === null || token.amount > 0n);
  $('assets').replaceChildren(
    asset(chosen.coin, amount(coin), price === null ? null : coins * price),
    ...held.map((token) => asset(token.symbol, token.amount === null ? 'unavailable' : amount(token.amount, token.decimals),
      token.symbol === 'WBNB' && price !== null && token.amount !== null ? Number(formatUnits(token.amount, 18)) * price : null)),
  );
  $('portfolio-account').textContent = name ? `${name} (${address})` : address;
  $('portfolio-note').textContent = `Block ${block.toLocaleString('en-US')} on ${chosen.name}.`
    + (chosen.tokens.length ? ` Also checked: ${chosen.tokens.map(({ symbol }) => symbol).join(', ')}.` : '')
    + (price !== null ? ' BNB price from the PancakeSwap USDT pool.' : '');
  $('portfolio').hidden = false;
}
async function look(text) {
  $('portfolio').hidden = true;
  say('lookup-message', status.state === 'ready' ? 'Asking through the mixnet…' : 'Connecting to the mixnet first…');
  const { address, name } = await resolve(text);
  await show(address, name);
  say('lookup-message', '');
}
action($('lookup'), 'submit', 'lookup-message', () => look($('account').value));

// Test wallet
let wallet = null;
function drawWallet() {
  $('wallet-none').hidden = Boolean(wallet);
  $('wallet-ready').hidden = !wallet;
  if (wallet) $('wallet-address').textContent = wallet.address;
}
function drawNetwork() {
  $('portfolio').hidden = true;
  $('wallet-test').hidden = !network().test;
  $('wallet-mainnet').hidden = network().test;
  say('send-message', '');
}
const saved = sessionStorage.getItem(KEY);
if (saved) wallet = new Wallet(saved);
$('network').addEventListener('change', drawNetwork);
drawNetwork();
drawWallet();

const copy = (id, label, value) => $(id).addEventListener('click', async () => {
  await navigator.clipboard.writeText(value());
  $(id).textContent = 'Copied';
  setTimeout(() => { $(id).textContent = label; }, 1500);
});
$('wallet-create').addEventListener('click', () => {
  wallet = new Wallet(Wallet.createRandom().privateKey);
  sessionStorage.setItem(KEY, wallet.privateKey);
  drawWallet();
});
copy('wallet-copy', 'Copy address', () => wallet.address);
copy('wallet-copy-key', 'Copy private key', () => wallet.privateKey);
action($('wallet-balance'), 'click', 'lookup-message', () => { $('account').value = wallet.address; return look(wallet.address); });

async function follow(messageId, chosen, hash) {
  say(messageId, `Sent. Waiting for a block. Transaction ${hash}`);
  const result = await receipt(chosen, hash);
  if (!result) say(messageId, `Sent, but not in a block after a minute. Transaction ${hash}`);
  else say(messageId, `${result.ok ? 'Confirmed' : 'Failed'} in block ${result.block.toLocaleString('en-US')} on ${chosen.name}. Transaction ${hash}`, !result.ok);
}
action($('send'), 'submit', 'send-message', async () => {
  const chosen = network();
  say('send-message', 'Preparing through the mixnet…');
  const { address } = await resolve($('send-to').value);
  await follow('send-message', chosen, await sendCoin(chosen, wallet, address, $('send-amount').value.trim()));
});

// Broadcast: the first press decodes, the second sends exactly what was shown.
let checked = null;
$('raw').addEventListener('input', () => {
  checked = null;
  $('decoded').hidden = true;
  $('broadcast-button').textContent = 'Check transaction';
});
action($('broadcast'), 'submit', 'broadcast-message', async () => {
  if (!checked) {
    const { transaction, network: chosen } = inspect($('raw').value);
    const facts = [
      ['Network', chosen.name], ['From', transaction.from], ['To', transaction.to ?? 'New contract'],
      ['Amount', `${amount(transaction.value)} ${chosen.coin}`], ['Data', transaction.data === '0x' ? 'None' : `${(transaction.data.length - 2) / 2} bytes`],
    ];
    $('decoded').replaceChildren(...facts.flatMap(([label, value]) => [element('dt', label), element('dd', value)]));
    $('decoded').hidden = false;
    $('broadcast-button').textContent = 'Send transaction';
    say('broadcast-message', '');
    checked = { raw: transaction.serialized, network: chosen };
    return;
  }
  const { raw, network: chosen } = checked;
  say('broadcast-message', 'Sending through the mixnet…');
  await follow('broadcast-message', chosen, await broadcast(chosen, raw));
});

// Report
let latest = null;
const VERDICTS = {
  sourceIp: 'An outside service sees a different address',
  exit: 'That address belongs to a listed Nym exit',
  bypass: 'Every attempt to get around the mixnet was stopped',
  latency: 'Every kind of request got an answer',
};
action($('report-form'), 'submit', 'report-message', async () => {
  $('report').hidden = true;
  latest = await runReport({ compare: $('compare').checked, progress: (text) => say('report-message', text) });
  $('verdicts').replaceChildren(...Object.entries(VERDICTS).map(([key, label]) => {
    const item = element('li', label);
    item.dataset.result = latest.results[key];
    item.append(element('span', latest.results[key], 'result'));
    return item;
  }));
  $('latency').replaceChildren(...latest.latency.map(({ name, mixnetMs, directMs, runs }) => row(element('td', runs < RUNS ? `${name} (${runs} of ${RUNS} runs answered)` : name), element('td', seconds(mixnetMs), 'number'), element('td', seconds(directMs), 'number'))));
  $('attempts').replaceChildren(...latest.bypass.attempts.map(({ path, by, ok }) => row(element('td', path), element('td', by), element('td', ok ? 'blocked' : 'NOT BLOCKED', ok ? '' : 'bad'))));
  $('report').hidden = false;
  say('report-message', '');
});
copy('copy-report', 'Copy as Markdown', () => toMarkdown(latest));
$('save-report').addEventListener('click', () => {
  const link = element('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(latest, null, 2)], { type: 'application/json' }));
  link.download = 'fogline-routing-report.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});
