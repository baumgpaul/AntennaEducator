const KEY = 'chunk-reload-at';

/**
 * After a deploy an open page can ask for a file of the old version that is gone.
 * Reload once to get the new version; a second failure within a minute is a real
 * error and goes to the error page.
 */
export function installChunkReload(reload: () => void = () => window.location.reload()): () => void {
  const onError = (event: Event) => {
    try {
      const last = Number(sessionStorage.getItem(KEY) ?? 0);
      if (Date.now() - last < 60_000) return;
      sessionStorage.setItem(KEY, String(Date.now()));
    } catch {
      return; // no storage: cannot rule out a reload loop
    }
    event.preventDefault();
    reload();
  };
  window.addEventListener('vite:preloadError', onError);
  return () => window.removeEventListener('vite:preloadError', onError);
}
