/**
 * UUID generation utility
 * Uses crypto.randomUUID() which is available in modern Node.js, Bun, and browsers
 */

/**
 * Generates a random UUID v4
 * Uses native crypto.randomUUID() for best performance and randomness
 * Falls back to manual generation if not available
 */
export function generateUUID(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  // Fallback for environments without crypto.randomUUID
  // Generates a UUID v4 compliant string
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function getRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);

  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
    return bytes;
  }

  for (let i = 0; i < length; i += 1) {
    bytes[i] = Math.floor(Math.random() * 256);
  }

  return bytes;
}

function randomHex(byteLength: number): string {
  let hex = "";

  while (/^0+$/.test(hex) || hex.length === 0) {
    hex = Array.from(getRandomBytes(byteLength), (byte) => byte.toString(16).padStart(2, "0")).join(
      ""
    );
  }

  return hex;
}

export function generateTraceId(): string {
  return randomHex(16);
}

export function generateSpanId(): string {
  return randomHex(8);
}
