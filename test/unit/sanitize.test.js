"use strict"
// Secret redaction of the report text. Run with `npm run test:unit`.

const { test } = require("node:test")
const assert = require("node:assert/strict")
const path = require("path")

const { createRedactor, REDACTED } = require(path.join(__dirname, "..", "..", "src", "sanitize"))

const redact = createRedactor(true, [])

// The message of a failed cy.request(), built the way Cypress 15/16 builds it (formatProp in the Cypress driver):
// each field is "Key: value", a string is cut by _.truncate(value, { length: 2000 }), an object is JSON.stringify(value, null, 2)
function cyRequestFailure({ url, requestHeaders, requestBody, responseHeaders, responseBody }) {
  const truncate = (text) => (text.length > 2000 ? `${text.slice(0, 1997)}...` : text)
  const format = (value) => (typeof value === "string" ? truncate(value) : JSON.stringify(value, null, 2))
  return [
    "cy.request() failed on:",
    "",
    url,
    "",
    "The request we sent was:",
    "",
    `Method: POST`,
    `URL: ${url}`,
    `Headers: ${format(requestHeaders)}`,
    `Body: ${format(requestBody)}`,
    "",
    "The response we got was:",
    "",
    `Status: 401 - Unauthorized`,
    `Headers: ${format(responseHeaders)}`,
    `Body: ${format(responseBody)}`,
  ].join("\n")
}

function plantedSecrets(text) {
  return [...new Set([...text.matchAll(/[A-Z]+-SECRET-\d+/g)].map((match) => match[0]))]
}

test("a failed cy.request() leaks no secret into the report", () => {
  const message = cyRequestFailure({
    url: "http://localhost:4000/login?access_token=QUERY-SECRET-1&page=2",
    requestHeaders: {
      authorization: "Bearer AUTH-SECRET-2",
      cookie: "session=COOKIE-SECRET-3",
      "x-csrf-token": "CSRF-SECRET-4",
      "kong-admin-token": "KONG-SECRET-5",
      "x-amz-security-token": "AMZ-SECRET-6",
      "x-goog-api-key": "GOOG-SECRET-7",
    },
    requestBody: {
      username: "user",
      newPassword: "PASSWORD-SECRET-8",
      aws_secret_access_key: "AWS-SECRET-9",
      private_key: "PRIVATE-SECRET-10",
      sessionToken: "SESSION-SECRET-11",
    },
    // Node gives Set-Cookie as an array: Cypress prints it as a JSON array, one cookie per line
    responseHeaders: {
      "set-cookie": ["session=SETCOOKIE-SECRET-12; Path=/; HttpOnly", "csrftoken=SETCOOKIE-SECRET-13; Path=/"],
      "content-type": "application/json",
    },
    responseBody: { error: "unauthorized" },
  })
  assert.equal(plantedSecrets(message).length, 13)

  const report = redact(message)

  assert.deepEqual(plantedSecrets(report), [])
  assert.match(report, /"username": "user"/)
  assert.match(report, /"content-type": "application\/json"/)
})

test("a secret cut by the 2000-character truncation of Cypress does not leak", () => {
  // the cut falls inside the secret value: its closing quote is gone
  const cutBody = (key, secret) => `{"items":"${"x".repeat(1950)}","${key}":"${secret}-${"y".repeat(200)}"}`
  const message = cyRequestFailure({
    url: "http://localhost:4000/login",
    requestHeaders: { "content-type": "text/plain" },
    requestBody: cutBody("cookie", "session=CUT-SECRET-1"),
    responseHeaders: { "content-type": "application/json" },
    responseBody: cutBody("password", "CUT-SECRET-2"),
  })
  assert.equal(plantedSecrets(message).length, 2)

  const report = redact(message)

  assert.deepEqual(plantedSecrets(report), [])
  // the redaction stops at the end of the line: the fields after a cut value stay readable
  assert.match(report, /Status: 401 - Unauthorized/)
  assert.match(report, /"content-type": "application\/json"/)
})

test("a quoted value that spans lines is redacted whole", () => {
  // console output and assertion messages are not JSON: a PEM key or a password keeps its raw newlines
  const text = [
    'private_key: "-----BEGIN PRIVATE KEY-----\nMIIE-PEM-SECRET-1\nPEM-SECRET-2\n-----END PRIVATE KEY-----"',
    `password: 'first line\nsecond-PASSWORD-SECRET-3'`,
    "next line",
  ].join("\n")

  const report = redact(text)

  assert.deepEqual(plantedSecrets(report), [])
  assert.match(report, /next line$/)
})

test("counters and other values whose key only looks like a secret stay readable", () => {
  const body = JSON.stringify({ usage: { prompt_tokens: 12, total_tokens: 30 }, max_tokens: 100, token_type: "Bearer" }, null, 2)

  assert.equal(redact(body), body)
})

test("the patterns that already worked keep working", () => {
  const cases = [
    ["Authorization: Bearer abc.def-123", `Authorization: ${REDACTED}`],
    [`{"password":"hunter2"}`, `{"password":${REDACTED}}`],
    ["?token=abc&x=1", `?token=${REDACTED}&x=1`],
    ["https://user:p4ss@host/x", `https://user:${REDACTED}@host/x`],
    ["Set-Cookie: a=b; Path=/", `Set-Cookie: ${REDACTED}`],
    ["sent Basic dXNlcjpwYXNzd29yZA== to the server", `sent Basic ${REDACTED} to the server`],
    ["jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc", `jwt ${REDACTED}`],
  ]
  for (const [input, expected] of cases) {
    assert.equal(redact(input), expected, input)
  }
})

test("redactSecrets: false keeps the text, redactPatterns still apply", () => {
  const redactOnlyCustom = createRedactor(false, ["INT-[0-9]{6}", { pattern: "customer-[0-9]+", flags: "i" }])

  assert.equal(redactOnlyCustom("password=x INT-123456 Customer-42"), `password=x ${REDACTED} ${REDACTED}`)
  assert.throws(() => createRedactor(true, ["("]), /invalid redactPatterns entry/)
  // Cypress sends the reporter options as JSON: a RegExp in cypress.config.js arrives as {}
  const regExpFromCypress = JSON.parse(JSON.stringify({ redactPatterns: [/INT-\d{6}/] })).redactPatterns
  assert.throws(() => createRedactor(true, regExpFromCypress), /arrives as \{\}: write its source as a string/)
})

test("redaction stays linear on large text without secrets", () => {
  // a pattern that backtracks over a long run of characters takes seconds on any of these shapes
  const shapes = {
    words: "a ".repeat(250_000),
    "words that contain secret": ("secret".repeat(20) + " ").repeat(4_000),
    "unclosed Set-Cookie arrays": '"set-cookie": ["a",'.repeat(25_000),
    "token characters with eyJ (JWT pattern)": "eyJ-".repeat(50_000),
    "dotted words (URL scheme pattern)": "a.".repeat(100_000),
  }
  for (const [name, text] of Object.entries(shapes)) {
    const start = process.hrtime.bigint()

    redact(text)

    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6
    assert.ok(elapsedMs < 1000, `${name}: redaction took ${elapsedMs.toFixed(0)} ms`)
  }
})
