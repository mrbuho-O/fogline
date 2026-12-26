// Runs inside client.html, a frame that holds the Nym client and nothing else. The client can start
// only one tunnel per page, so tunnel.js throws this frame away when a tunnel dies.
import { getTunnelState, mixFetch, mixGetUrl, setupMixTunnel } from '@nymproject/mix-fetch';

window.mixnet = Object.freeze({ setup: setupMixTunnel, state: getTunnelState, fetch: mixFetch, getUrl: mixGetUrl });
