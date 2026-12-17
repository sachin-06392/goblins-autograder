import crypto from "node:crypto";

// Join codes are read aloud in a classroom and typed by 11-year-olds, so the
// alphabet excludes everything that gets misheard or misread: no 0/O, 1/I/L,
// 5/S, 2/Z, 8/B. What is left is unambiguous out loud and on a whiteboard.
const CODE_ALPHABET = "ACDEFGHJKMNPQRTUVWXY34679";

export function joinCode(len = 6): string {
  const bytes = crypto.randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

/** Unguessable token for teacher links and student sessions. */
export function secretToken(bytes = 24): string {
  return crypto.randomBytes(bytes).toString("base64url");
}
