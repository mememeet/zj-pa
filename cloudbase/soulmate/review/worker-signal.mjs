export function relayWorkerSignal(type, { broadcast, wake }) {
  if (type === "changed" || type === "failed") broadcast();
  if (type === "changed") wake();
}
