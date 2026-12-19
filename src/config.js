/**
 * Global runtime configuration for G502 Hub Web.
 *
 * `DEV_MODE` defaults to `false` so production builds show zero simulator/demo controls.
 * Enable Dev Mode either by:
 *   1. Setting `DEV_MODE = true` below during local development, OR
 *   2. Calling `setG502DevMode(true)` (or setting `window.G502_DEV_MODE = true` before boot)
 *      from the browser DevTools console.
 */

export const APP_VERSION = "1.2.0";
export const DEV_MODE = false;

if (typeof globalThis !== "undefined" && typeof globalThis.G502_DEV_MODE !== "boolean") {
  globalThis.G502_DEV_MODE = DEV_MODE;
}

export function isDevMode() {
  if (typeof globalThis !== "undefined" && typeof globalThis.G502_DEV_MODE === "boolean") {
    return globalThis.G502_DEV_MODE;
  }
  return DEV_MODE;
}
