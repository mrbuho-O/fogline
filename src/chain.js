// BNB Chain reads and writes. Knows nothing about the page, and has no network access of its own.
import {
  AbiCoder, Contract, FetchRequest, Interface, JsonRpcProvider, Transaction,
  ZeroAddress, formatUnits, getAddress, isAddress, namehash, parseUnits,
} from '../vendor/ethers.min.js';
import { getUrl } from './tunnel.js';

const token = (symbol, address, decimals = 18) => ({ symbol, address, decimals });

export const NETWORKS = {
  56: {
    id: 56, name: 'BNB Smart Chain', coin: 'BNB', test: false,
    rpc: ['https://bsc-dataseed.bnbchain.org', 'https://bsc-rpc.publicnode.com'],
    tokens: [
      token('USDT', '0x55d398326f99059fF775485246999027B3197955'),
      token('USDC', '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d'),
      token('USD1', '0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d'),
      token('FDUSD', '0xc5f0f7b66764F6ec8C8Dff7BA683102295E16409'),
      token('BTCB', '0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c'),
      token('CAKE', '0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82'),
      token('WBNB', '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c'),
    ],
    pricePair: '0x16b9a82891338f9bA80E2D6970FddA79D1eb0daE', // PancakeSwap v2, USDT / WBNB
    names: '0x08CEd32a7f3eeC915Ba84415e9C07a7286977956', // Space ID registry for .bnb
  },
  204: { id: 204, name: 'opBNB', coin: 'BNB', test: false, rpc: ['https://opbnb-mainnet-rpc.bnbchain.org'], tokens: [] },
  97: {
    id: 97, name: 'BNB Smart Chain Testnet', coin: 'tBNB', test: true,
    rpc: ['https://bsc-testnet-dataseed.bnbchain.org', 'https://bsc-testnet-rpc.publicnode.com'], tokens: [],
  },
  5611: { id: 5611, name: 'opBNB Testnet', coin: 'tBNB', test: true, rpc: ['https://opbnb-testnet-rpc.bnbchain.org'], tokens: [] },
};

const MULTICALL = '0xcA11bde05977b3631167028862bE2a173976CA11';
const multicall = new Interface([
  'function aggregate3((address target, bool allowFailure, bytes callData)[] calls) view returns ((bool success, bytes returnData)[])',
  'function getEthBalance(address account) view returns (uint256)',
  'function getBlockNumber() view returns (uint256)',
]);
const erc20 = new Interface(['function balanceOf(address account) view returns (uint256)']);
const pair = new Interface(['function getReserves() view returns (uint112 usdt, uint112 wbnb, uint32 updated)']);
const uint = (data) => AbiCoder.defaultAbiCoder().decode(['uint256'], data)[0];

const providers = new Map();
const preferred = new Map();

function provider(network, index) {
  const url = network.rpc[index];
  if (!providers.has(url)) {
    const request = new FetchRequest(url);
    request.getUrlFunc = getUrl;
    request.timeout = 60_000;
    providers.set(url, new JsonRpcProvider(request, network.id, { staticNetwork: true }));
  }
  return providers.get(url);
}

// A node that rejects a call has answered. Only a node that cannot be reached is worth replacing.
const unreachable = (error) => ['NETWORK_ERROR', 'SERVER_ERROR', 'TIMEOUT'].includes(error?.code)
  || /tunnel|dns|connect|timed? ?out|reset/i.test(error?.message ?? '') && !error?.code;

async function ask(network, run) {
  const first = preferred.get(network.id) ?? 0;
  try {
    return await run(provider(network, first));
  } catch (error) {
    if (network.rpc.length < 2 || !unreachable(error)) throw error;
    const other = (first + 1) % network.rpc.length;
    const result = await run(provider(network, other));
    preferred.set(network.id, other);
    return result;
  }
}

// Everything the account view needs, as one eth_call. One trip through the mixnet, not nine.
export function portfolioCall(network, account) {
  const calls = [
    { target: MULTICALL, allowFailure: false, callData: multicall.encodeFunctionData('getBlockNumber') },
    { target: MULTICALL, allowFailure: false, callData: multicall.encodeFunctionData('getEthBalance', [account]) },
    ...network.tokens.map(({ address }) => ({ target: address, allowFailure: true, callData: erc20.encodeFunctionData('balanceOf', [account]) })),
  ];
  if (network.pricePair) calls.push({ target: network.pricePair, allowFailure: true, callData: pair.encodeFunctionData('getReserves') });
  return { to: MULTICALL, data: multicall.encodeFunctionData('aggregate3', [calls]) };
}

export function readPortfolio(network, data) {
  const [rows] = multicall.decodeFunctionResult('aggregate3', data);
  const tokens = network.tokens.map((entry, index) => {
    const row = rows[index + 2];
    return { ...entry, amount: row.success && row.returnData.length === 66 ? uint(row.returnData) : null };
  });
  let price = null;
  if (network.pricePair && rows.at(-1).success) {
    const { usdt, wbnb } = pair.decodeFunctionResult('getReserves', rows.at(-1).returnData);
    if (wbnb > 0n) price = Number(formatUnits((usdt * 10n ** 18n) / wbnb, 18));
  }
  return { block: Number(uint(rows[0].returnData)), coin: uint(rows[1].returnData), tokens, price };
}

export async function portfolio(network, account) {
  return readPortfolio(network, await ask(network, (node) => node.call(portfolioCall(network, account))));
}

// Turns an address or a .bnb name into an address. Names are read from Space ID on chain, so no
// name service learns who is asking.
export async function resolve(text) {
  const value = text.trim();
  if (isAddress(value)) return { address: getAddress(value), name: null };
  if (/^0x/i.test(value)) throw new Error('This address has a typo. Check it and try again.');
  if (!/^[^\s.]+(\.[^\s.]+)*\.bnb$/i.test(value)) throw new Error('Enter a 0x address or a .bnb name.');
  const name = value.toLowerCase();
  const node = namehash(name);
  const address = await ask(NETWORKS[56], async (rpc) => {
    const registry = new Contract(NETWORKS[56].names, ['function resolver(bytes32) view returns (address)'], rpc);
    const resolver = await registry.resolver(node);
    if (resolver === ZeroAddress) return ZeroAddress;
    return new Contract(resolver, ['function addr(bytes32) view returns (address)'], rpc).addr(node);
  });
  if (address === ZeroAddress) throw new Error(`${name} doesn't point to an address.`);
  return { address, name };
}

// Signs in the page, then sends only the signed bytes. The three reads leave as one request.
export async function sendCoin(network, wallet, to, amount) {
  if (!network.test) throw new Error('Fogline only signs on test networks.');
  const value = parseUnits(amount, 18);
  if (value < 0n) throw new Error('Enter a positive amount.');
  const from = wallet.address;
  const [nonce, gas, fee] = await ask(network, (node) => Promise.all([
    node.getTransactionCount(from, 'pending'),
    node.estimateGas({ from, to, value }),
    node.send('eth_gasPrice', []),
  ]));
  const raw = await wallet.signTransaction({ type: 0, chainId: network.id, nonce, to, value, gasLimit: gas, gasPrice: BigInt(fee) });
  return broadcast(network, raw);
}

export function inspect(raw) {
  let transaction;
  try { transaction = Transaction.from(raw.trim()); } catch { throw new Error("This isn't a signed transaction. It should start with 0x."); }
  if (!transaction.isSigned()) throw new Error("This transaction isn't signed yet.");
  const network = NETWORKS[Number(transaction.chainId)];
  if (!network) throw new Error(`This transaction is for chain ${transaction.chainId}, which Fogline doesn't support.`);
  return { transaction, network };
}

export async function broadcast(network, raw) {
  const { transaction } = inspect(raw);
  if (Number(transaction.chainId) !== network.id) throw new Error('This transaction is for a different network.');
  // Sending the same signed bytes twice is safe: the network accepts them once.
  try {
    await ask(network, (node) => node.send('eth_sendRawTransaction', [transaction.serialized]));
  } catch (error) {
    if (!/already known|known transaction/i.test(JSON.stringify(error?.error ?? error?.message ?? ''))) throw error;
  }
  return transaction.hash;
}

export async function receipt(network, hash, tries = 20) {
  for (let attempt = 0; attempt < tries; attempt += 1) {
    const found = await ask(network, (node) => node.send('eth_getTransactionReceipt', [hash]));
    if (found) return { block: Number(found.blockNumber), ok: found.status === '0x1' };
    await new Promise((done) => setTimeout(done, 3000));
  }
  return null;
}
