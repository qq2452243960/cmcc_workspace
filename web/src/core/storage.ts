export type StorageTarget = Storage | 'local' | 'session' | null | undefined;

function resolveStorage(target: StorageTarget): Storage | null {
  if (!target) return null;
  if (typeof target === 'string') {
    return target === 'local' ? window.localStorage : window.sessionStorage;
  }
  return target;
}

export function safeStorageGet(storage: StorageTarget, key: string): string | null {
  try {
    return resolveStorage(storage)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function safeStorageSet(storage: StorageTarget, key: string, value: string): boolean {
  try {
    const target = resolveStorage(storage);
    if (!target) return false;
    target.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
