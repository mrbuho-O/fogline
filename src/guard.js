// Leak guard. Runs before every other script on the page.
//
// The mixnet client opens its connections from a Web Worker inside its own frame (client.html). No
// page of Fogline needs a direct connection of its own, so an attempt to open one is a bug. The guard
// refuses it and records it.
//
// The Content Security Policy blocks most of these as well, but it doesn't cover WebRTC. In the
// client's frame it also has to allow every `wss:` host, because gateway names are only known at run
// time. The guard closes both gaps.
(function () {
  'use strict';

  const TOPOLOGY_HOST = 'validator.nymtech.net';
  const blocked = [];
  let testing = false;

  const native = {
    fetch: window.fetch.bind(window),
    xhrOpen: XMLHttpRequest.prototype.open,
    WebSocket: window.WebSocket,
  };

  function parse(input) {
    const raw = typeof Request !== 'undefined' && input instanceof Request ? input.url : String(input);
    return new URL(raw, location.href);
  }

  // The page may read its own files, and the public list of Nym nodes. The mixnet client already
  // contacts that same host to start up, so reading the list tells it nothing new.
  function allowed(url) {
    return url.origin === location.origin || (url.protocol === 'https:' && url.hostname === TOPOLOGY_HOST);
  }

  function refuse(api, target) {
    let host = 'unknown';
    try { host = parse(target).host || host; } catch { /* keep 'unknown' */ }
    const entry = { api, host, test: testing, at: new Date().toISOString() };
    blocked.push(entry);
    window.dispatchEvent(new CustomEvent('fogline:blocked', { detail: entry }));
    return new Error(`Fogline blocked a direct ${api} connection to ${host}`);
  }

  window.fetch = function (input, init) {
    let url;
    try { url = parse(input); } catch (error) { return Promise.reject(error); }
    return allowed(url) ? native.fetch(input, init) : Promise.reject(refuse('fetch', url));
  };

  XMLHttpRequest.prototype.open = function (method, target, ...rest) {
    if (!allowed(parse(target))) throw refuse('XMLHttpRequest', target);
    return native.xhrOpen.call(this, method, target, ...rest);
  };

  navigator.sendBeacon = function (target) { refuse('sendBeacon', target); return false; };

  // These have no use on this page, whatever the address.
  function forbid(name, targetOf) {
    if (!(name in window)) return;
    window[name] = function () { throw refuse(name, targetOf(arguments)); };
  }
  forbid('WebSocket', (args) => args[0]);
  forbid('EventSource', (args) => args[0]);
  forbid('WebTransport', (args) => args[0]);
  forbid('RTCPeerConnection', () => 'stun:any-server');
  forbid('webkitRTCPeerConnection', () => 'stun:any-server');

  // Ask the browser itself, with the guard out of the way, and wait for its policy to object.
  function policyBlocks(directive, host, attempt) {
    return new Promise((resolve) => {
      const finish = (result) => {
        document.removeEventListener('securitypolicyviolation', onViolation);
        clearTimeout(timer);
        resolve(result);
      };
      const onViolation = (event) => {
        if (event.effectiveDirective === directive && event.blockedURI.includes(host)) finish(true);
      };
      const timer = setTimeout(() => finish(false), 3000);
      document.addEventListener('securitypolicyviolation', onViolation);
      attempt();
    });
  }

  // Tries to reach `target` directly in every way the page could, and returns what stopped each one.
  // Nothing should leave the browser: a request that does is reported as a failure.
  async function selfTest(target) {
    const url = new URL(target);
    const socket = `wss://${url.host}/`;
    const refused = async (attempt) => {
      const before = blocked.length;
      try { await attempt(); } catch { /* the guard throws, which is the point */ }
      return blocked.length === before + 1;
    };
    testing = true;
    try {
      const results = [
        { path: 'fetch', by: 'guard', ok: await refused(() => window.fetch(url)) },
        { path: 'XMLHttpRequest', by: 'guard', ok: await refused(() => new XMLHttpRequest().open('POST', url)) },
        { path: 'sendBeacon', by: 'guard', ok: await refused(() => navigator.sendBeacon(url)) },
        { path: 'EventSource', by: 'guard', ok: await refused(() => new EventSource(url)) },
        { path: 'WebSocket', by: 'guard', ok: await refused(() => new WebSocket(socket)) },
        { path: 'WebRTC', by: 'guard', ok: await refused(() => new RTCPeerConnection()) },
      ];
      results.push({
        path: 'fetch without the guard',
        by: 'Content Security Policy',
        ok: await policyBlocks('connect-src', url.host, () => native.fetch(url).catch(() => {})),
      });
      results.push({
        path: 'WebSocket without the guard',
        by: 'Content Security Policy',
        ok: await policyBlocks('connect-src', url.host, () => { try { new native.WebSocket(socket); } catch { /* some browsers throw */ } }),
      });
      results.push({
        path: 'image tag',
        by: 'Content Security Policy',
        ok: await policyBlocks('img-src', url.host, () => { new Image().src = url.href; }),
      });
      return results;
    } finally {
      testing = false;
    }
  }

  window.foglineGuard = Object.freeze({
    selfTest,
    // Real leaks only. Attempts made by the self-test are left out.
    leaks: () => blocked.filter((entry) => !entry.test),
    topologyHost: TOPOLOGY_HOST,
  });
})();
