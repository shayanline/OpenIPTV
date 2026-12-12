/** Report a restored connection once, even when Samsung and browser events both fire. */
export function subscribeNetworkRestored(onRestored: () => void): () => void {
  const network = window.webapis?.network;
  let connected = navigator.onLine !== false;
  let active = true;
  let listenerId: number | undefined;
  try {
    connected = network?.isConnectedToGateway?.() ?? connected;
  } catch {
    // Browser events remain available when the native API is unavailable.
  }

  const changed = (next: boolean) => {
    if (!active || next === connected) return;
    connected = next;
    if (next) onRestored();
  };
  const online = () => changed(true);
  const offline = () => changed(false);
  window.addEventListener("online", online);
  window.addEventListener("offline", offline);

  try {
    const states = network?.NetworkState;
    if (states) {
      listenerId = network?.addNetworkStateChangeListener?.((state) => {
        if (state === states.GATEWAY_CONNECTED) changed(true);
        else if (state === states.GATEWAY_DISCONNECTED) changed(false);
      });
    }
  } catch {
    // A widget without native network access still has the browser fallback.
  }

  return () => {
    if (!active) return;
    active = false;
    window.removeEventListener("online", online);
    window.removeEventListener("offline", offline);
    if (listenerId !== undefined) {
      try {
        network?.removeNetworkStateChangeListener?.(listenerId);
      } catch {
        // Ignore a native listener that was already released during shutdown.
      }
    }
  };
}
