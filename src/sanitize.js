// Sanitization of the content written to the report (and therefore uploaded to Xray / stored as CI artifact).

const REDACTED = "[REDACTED]"

// A key holds a secret when "secret" or "password" is anywhere in its name (aws_secret_access_key,
// password_confirmation, newPassword), or when the name ends with one of the words below, whatever
// comes before (x-csrf-token, kong-admin-token, x-goog-api-key). "total_tokens" and "token_type" stay readable.
const SECRET_KEY_PARTS = ["secret", "passw(?:or)?d"]
const SECRET_KEY_ENDINGS = [
  "authorization",
  "token",
  "pwd",
  "(?:api|private|access|subscription|signing|encryption|master)[-_]?key",
  "sess(?:ion)?[-_]?id",
]
// Bounded quantifiers keep the scan linear on long words (base64 blobs, minified code)
const SECRET_KEY = `[\\w.-]{0,64}?(?:${SECRET_KEY_PARTS.join("|")})[\\w.-]{0,64}|[\\w.-]{0,64}?(?:${SECRET_KEY_ENDINGS.join("|")})`

// A quoted value may span lines (a PEM key in console output): it is redacted up to its closing quote
const QUOTED = `"(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'`
// Cypress cuts a string over 2000 characters and ends it with "...": a secret cut there has no closing quote.
// Redact it up to the "..." at the end of its line, so that the fields after it stay readable
const CUT = `"[^"\\r\\n]*\\.\\.\\.(?=[\\r\\n]|$)|'[^'\\r\\n]*\\.\\.\\.(?=[\\r\\n]|$)`
// A quote that never closes: redact up to the end of the line
const UNTERMINATED = `"[^"\\r\\n]*|'[^'\\r\\n]*`
// A JSON array of strings: Cypress prints the Set-Cookie response header this way, one cookie per line
const STRING_ARRAY = `\\[\\s*(?:(?:${QUOTED})\\s*(?:,\\s*)?)*\\]`
// value: array of strings, quoted string (cut, closed or never closed), auth scheme + credentials, or a bare value up to a delimiter
const VALUE = `(?:${STRING_ARRAY}|${CUT}|${QUOTED}|${UNTERMINATED}|(?:Bearer|Basic|Digest|Token)\\s+[^\\s"',;&}\\]]+|[^\\s"',;&}\\]]+)`

const DEFAULT_PATTERNS = [
  // Cookie / Set-Cookie: the value holds several cookies separated by ";", redact the whole value
  // (array of strings, quoted string, or everything up to the end of the line)
  {
    regex: new RegExp(`(["']?)\\b((?:set-)?cookie)\\b\\1(\\s*[:=]\\s*)(?:${STRING_ARRAY}|${CUT}|${QUOTED}|${UNTERMINATED}|[^\\r\\n"'}]+)`, "gi"),
    replace: (match, quote, key, separator) => `${quote}${key}${quote}${separator}${REDACTED}`,
  },
  // key: value / key=value / "key": "value". The key starts after a delimiter, so it is matched whole.
  {
    regex: new RegExp(`(?<![\\w.-])(["']?)(${SECRET_KEY})\\1(\\s*[:=]\\s*)${VALUE}`, "gi"),
    replace: (match, quote, key, separator) => `${quote}${key}${quote}${separator}${REDACTED}`,
  },
  // credentials not preceded by a known key: at least 12 characters and at least one digit or "+/=",
  // so that ordinary words ("Basic authentication") are not redacted
  {
    regex: /\b(Bearer|Basic)\s+(?=[A-Za-z0-9\-._~+/]*[0-9+/=])[A-Za-z0-9\-._~+/]{12,}=*/g,
    replace: (match, scheme) => `${scheme} ${REDACTED}`,
  },
  // JSON Web Tokens
  { regex: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, replace: () => REDACTED },
  // credentials in URLs: https://user:password@host
  { regex: /\b([a-z][a-z0-9+.-]{0,31}:\/\/[^\s:/@]+):[^\s@/]+@/gi, replace: (match, prefix) => `${prefix}:${REDACTED}@` },
]

// A redactPatterns entry: string (source of the regex) or { pattern, flags } (e.g. { pattern: "secret", flags: "i" }).
// A RegExp works only outside Cypress: Cypress sends the reporter options as JSON, where a RegExp becomes {}.
// An invalid entry stops the reporter with a clear error: silently skipping it would leak what it should redact.
function toRegExp(entry) {
  if (entry instanceof RegExp) {
    return entry.flags.includes("g") ? entry : new RegExp(entry.source, entry.flags + "g")
  }
  const isObject = entry !== null && typeof entry === "object"
  const source = isObject ? entry.pattern : entry
  const flags = isObject && entry.flags ? String(entry.flags) : ""
  if (typeof source !== "string" || source === "") {
    const hint = isObject && Object.keys(entry).length === 0 ? " (a RegExp in the Cypress config arrives as {}: write its source as a string)" : ""
    throw new Error(`cypress-xray-junit-reporter: invalid redactPatterns entry ${JSON.stringify(entry)}: expected a string or { pattern, flags }${hint}`)
  }
  try {
    return new RegExp(source, flags.includes("g") ? flags : flags + "g")
  } catch (error) {
    throw new Error(`cypress-xray-junit-reporter: invalid redactPatterns entry ${JSON.stringify(entry)}: ${error.message}`)
  }
}

/**
 * Builds the redaction function from the reporter options.
 * @param {boolean} redactSecrets - apply the built-in patterns (default true)
 * @param {Array<string|RegExp|{pattern: string, flags?: string}>} redactPatterns - additional patterns, every match is replaced with [REDACTED]
 * @returns {(text: string) => string}
 */
function createRedactor(redactSecrets, redactPatterns) {
  const patterns = redactSecrets ? [...DEFAULT_PATTERNS] : []
  const extra = Array.isArray(redactPatterns) ? redactPatterns : redactPatterns ? [redactPatterns] : []
  extra.forEach((pattern) => patterns.push({ regex: toRegExp(pattern), replace: () => REDACTED }))

  return function redact(text) {
    if (!text || typeof text !== "string") {
      return text
    }
    return patterns.reduce((result, { regex, replace }) => result.replace(regex, replace), text)
  }
}

/**
 * Escapes Jira wiki markup, so that text coming from tests (e.g. error messages quoting the page under test)
 * cannot inject links, images, macros or formatting in Xray comments.
 */
function escapeJiraMarkup(text) {
  if (!text) {
    return text
  }
  return String(text).replace(/[\\{}[\]!|*_^~+\-?#]/g, (char) => `\\${char}`)
}

module.exports = { REDACTED, createRedactor, escapeJiraMarkup }
