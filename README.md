# Fogline

Use BNB Chain without showing the node your IP address.

**App:** https://mrbuho-o.github.io/fogline/ · **Video, 90 seconds:** [pitch.mp4](https://mrbuho-o.github.io/fogline/docs/pitch.mp4) · **Measured run:** [ROUTING-REPORT.md](ROUTING-REPORT.md)

![Fogline showing the balances of a public exchange address, with every request listed beside them](docs/app.png)

A wallet asks a node for balances and hands it transactions to send. That node learns your IP address and which accounts you care about. Fogline is a small wallet page that sends all of this through the [Nym mixnet](https://nym.com/), blocks anything that tries to go around it, and measures whether that worked.

Built for the Nym track of the BNB Chain Privacy Hackathon.

## What it does

- Shows BNB and token balances on BNB Smart Chain, opBNB and their testnets, for an address or a `.bnb` name.
- Creates a throwaway key and sends test BNB on the two testnets.
- Decodes and sends a transaction you signed somewhere else, on all four networks.
- Lists every request as it happens, with its host, route and time.
- Runs a Routing Report you can copy as Markdown or download as JSON.

There is no server, no account, no analytics and no build step. The files in this repository are what the browser runs.

## How a request travels

```
page ─► mixnet client (own frame) ─► entry gateway ─► 3 mix nodes ─► exit ─► BNB Chain node
```

TLS runs from the browser to the node, so the exit can't read the request. The gateway sees your IP address but not where the request goes. The node sees the exit's IP address.

## Which connections go where

| Connection | Route | Why |
|---|---|---|
| Balances, `.bnb` names, gas, nonce, sending, receipts | mixnet | These link you to your accounts |
| DNS lookups for those hosts | mixnet | The client asks Quad9 or Cloudflare over the mixnet |
| `validator.nymtech.net` | direct | The client needs the public list of Nym nodes to start |
| Entry gateway, over `wss:` | direct | This connection carries the mixnet packets |
| Comparison requests in a report | direct, only if you tick the box | A comparison needs a direct measurement |

## How bypasses are stopped

1. **Content Security Policy.** The page may only contact its own origin and the Nym node list. The mixnet client runs in [its own frame](client.html), the only place where `wss:` is allowed.
2. **Leak guard** ([src/guard.js](src/guard.js)). Loads first in the page and in the client's frame, and refuses direct connections from every network API, including WebRTC, which the policy doesn't cover.
3. **No fallback.** If the mixnet can't be reached, requests fail. Fogline tests each new path with a real request before using it. If a gateway or exit is dead, it starts again with a new path and a new Nym identity, up to five times. A path that stops answering later is replaced the same way, and the waiting requests are sent again.
4. **Test on every report.** Fogline tries to reach a BNB Chain node directly in nine ways, including two with the guard out of the way. The report fails if any attempt gets through, or if anything was blocked unexpectedly during the session.

The comparison runs in a [separate frame](baseline.html) with its own policy. The frame gets fixed sample requests, never your account or key, and is removed afterwards.

## Limits

- Balances and transactions are public. Fogline hides where a request came from, not what is on the chain.
- Balances are read in one call, so the node knows which account that call asked about. Requests sent close together can be linked to each other.
- The mixnet client has to be able to open any `wss:` connection, because gateway names are only known at run time. The page itself can't.
- Browser extensions can bypass both layers.
- Your internet provider can see that you use Nym.
- GitHub Pages sees your IP address when you load the app. You can also run it yourself.
- Keys are for test networks only. They stay in the tab's session storage.

## BNB Chain parts used

BNB Smart Chain and opBNB nodes, BEP-20 tokens, the PancakeSwap USDT/WBNB pool for the BNB price, and Space ID for `.bnb` names, read on chain.

### One packet for all balances

The mixnet cuts a request into packets of about 2 KB, and each extra packet adds delay. A Multicall3 request for seven tokens is 4.6 KB. In our tests it took about 3 seconds, against 0.8 for a small request, and sometimes never finished. Fogline sends `eth_call` a small read-only program instead ([src/chain.js](src/chain.js)). The node runs it and returns the block, all balances and the price. The request is about 1 KB and nothing is deployed.

## Run it

Serve the folder with any static server:

```
python -m http.server 8000
```

Open http://localhost:8000. The 18 offline tests are at http://localhost:8000/test/.

If you change the import map in `client.html`, update its hash in the policy above it. The browser console shows the right value.

## Code

| File | Job |
|---|---|
| `src/guard.js` | Blocks and tests direct connections |
| `src/tunnel.js` | Starts and replaces the mixnet client, sends and logs requests |
| `src/client.js` | Loads the Nym client inside its frame |
| `src/chain.js` | BNB Chain reads, signing and broadcasting |
| `src/report.js` | Runs the Routing Report |
| `src/baseline.js` | Direct requests for the comparison, inside its frame |
| `src/ui.js` | The page |
| `vendor/` | Unmodified npm files with their [hashes](vendor/VENDOR.md) |

Fogline was built with AI assistance.

MIT licensed. The files in `vendor/` keep their own licences.
