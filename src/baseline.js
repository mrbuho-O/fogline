// Sends the comparison requests of a Routing Report over the normal internet, on purpose.
// It never sees an account or a key: report.js only passes it fixed sample requests.
window.addEventListener('message', async ({ origin, source, data }) => {
  if (origin !== location.origin || source !== window.parent) return;
  const { id, url, init } = data;
  const started = performance.now();
  try {
    const response = await fetch(url, { ...init, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20_000) });
    const text = await response.text();
    source.postMessage({ id, text, ms: performance.now() - started }, origin);
  } catch (error) {
    source.postMessage({ id, error: error.message }, origin);
  }
});
