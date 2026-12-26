# Routing Report: Fogline

Run on 2026-12-26T12:07:27.306Z in Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0.
The mixnet was ready after 17985 ms, on attempt 1.

## 1. Outbound flows

| Flow | Host | Route | Sent | Failed | Reason for clearnet |
|---|---|---|---|---|---|
| exit test | bsc-dataseed.bnbchain.org | mixnet | 1 | 0 |  |
| eth_call | bsc-dataseed.bnbchain.org | mixnet | 1 | 1 |  |
| eth_call | bsc-rpc.publicnode.com | mixnet | 1 | 0 |  |
| source IP check | api.ipify.org | mixnet | 1 | 0 |  |
| BSC: latest block | bsc-dataseed.bnbchain.org | mixnet | 3 | 0 |  |
| BSC: all balances and BNB price | bsc-dataseed.bnbchain.org | mixnet | 3 | 3 |  |
| BSC Testnet: gas price | bsc-testnet-dataseed.bnbchain.org | mixnet | 3 | 0 |  |
| BSC Testnet: account nonce | bsc-testnet-dataseed.bnbchain.org | mixnet | 3 | 0 |  |
| DNS lookups for these hosts | 9.9.9.9 or 1.1.1.1 | mixnet | not counted |  |  |
| List of Nym nodes | validator.nymtech.net | clearnet | not counted |  | The client needs this list before it can use the mixnet. The report reads it again to confirm the exit. |
| Entry gateway | a Nym gateway, chosen at start | clearnet | not counted |  | This connection carries the mixnet packets. The gateway sees your IP address, not where your requests go. |
| Comparison requests | the echo service and the timed BNB Chain nodes | clearnet | 10 |  | Sent only when you ask for the comparison, from a separate frame that is removed afterwards. |

Counts come from the log of requests the page really sent. The mixnet client makes the uncounted ones itself.

## 2. Source IP seen by an echo service

| Path | Address seen by https://api.ipify.org |
|---|---|
| Mixnet | 194.29.186.186 |
| Direct | a different address, left out of this report |

- Addresses differ: **pass**
- Mixnet address belongs to a listed Nym exit: **pass** (node in HK, one of 623 exits)

## 3. Bypass check

Fogline tried to reach a BNB Chain node directly in 9 ways.

| Attempt | Stopped by | Result |
|---|---|---|
| fetch | guard | blocked |
| XMLHttpRequest | guard | blocked |
| sendBeacon | guard | blocked |
| EventSource | guard | blocked |
| WebSocket | guard | blocked |
| WebRTC | guard | blocked |
| fetch without the guard | Content Security Policy | blocked |
| WebSocket without the guard | Content Security Policy | blocked |
| image tag | Content Security Policy | blocked |

- Unexpected direct requests during this session: 0
- Result: **pass**

Limits: the page itself can't open a `wss:` connection. The mixnet client, in its own frame, can open one to any host, because gateway addresses aren't known in advance. Browser extensions and the operating system are outside its reach.

## 4. Latency, median of the runs that got an answer

| Flow | Mixnet | Direct | Runs answered |
|---|---|---|---|
| BSC: latest block | 2426 ms | 104 ms | 3 of 3 |
| BSC: all balances and BNB price | not measured | not measured | 0 of 3 |
| BSC Testnet: gas price | 2256 ms | 239 ms | 3 of 3 |
| BSC Testnet: account nonce | 703 ms | 229 ms | 3 of 3 |

- Result: **fail**
