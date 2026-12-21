import type { Platform, Store } from "./contracts";

// Even obtaining a Storage object can throw on a restricted device.
// Resolve it lazily so the same modules are safe during server rendering.
function storage(key: "localStorage" | "sessionStorage"): Store<string> {
  return {
    get(name) {
      try { return window[key].getItem(name); } catch { return undefined; }
    },
    set(name, value) {
      try { window[key].setItem(name, value); return true; } catch { return false; }
    },
    remove(name) {
      try { window[key].removeItem(name); return true; } catch { return false; }
    },
  };
}

export const session = storage("sessionStorage");
export const preferences: Platform["preferences"] = {
  ...storage("localStorage"),
  onExternalChange(key, notify) {
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) notify();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  },
};
