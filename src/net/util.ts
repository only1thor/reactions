import { sha256 } from '@noble/hashes/sha2.js';

export const bytesToHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const hexToBytes = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
export const randomHex = (bytes: number) => bytesToHex(crypto.getRandomValues(new Uint8Array(bytes)));
export const isHex = (s: unknown, length: number): s is string => typeof s === 'string' && s.length === length && /^[0-9a-f]+$/.test(s);

/** SHA-256 of some JSON data, as hex. */
export const digest = (...data: unknown[]) => bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(data))));

/** URL-safe base64, for invite links. */
export function encode64(text: string): string {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function decode64(s: string): string {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
