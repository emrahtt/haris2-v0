import { AsyncLocalStorage } from "node:async_hooks";
import { identifyModel, type ModelActivity, type ModelIdentity } from "./model-receipt";

// Aynı anda işlenen belgelerin ve sohbetlerin kayıtlarını birbirinden ayırır.
const current = new AsyncLocalStorage<ModelActivity[]>();

export function withModelActivity<T>(entries: ModelActivity[], work: () => Promise<T>) {
  return current.run(entries, work);
}

export function recordActivity(operation: string, identity: ModelIdentity) {
  const entries = current.getStore();
  if (entries && !entries.some(e => e.operation === operation && e.model === identity.model && e.modelSource === identity.modelSource)) {
    entries.push({ operation, ...identity });
  }
}

export function recordReply(operation: string, response: unknown, requested: string) {
  const identity = identifyModel(response, requested);
  recordActivity(operation, identity);
  return identity;
}
