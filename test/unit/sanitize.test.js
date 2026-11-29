"use strict"
// Secret redaction of the report text. Run with `npm run test:unit`.

const { test } = require("node:test")
const assert = require("node:assert/strict")
const path = require("path")

const { createRedactor, REDACTED } = require(path.join(__dirname, "..", "..", "src", "sanitize"))

const redact = createRedactor(true, [])

// The message of a failed cy.request(), built the way Cypress 15/16 builds it: each field is
// "Key: value", and an object value is JSON.stringify(value, null, 2) (formatProp in the Cypress driver)
function cyRequestFailure({ url, requestHeaders, requestBody, responseHeaders, responseBody }) {
  const format = (value) => (typeof value === "string" ? value : JSON.stringify(value, null, 2))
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
})

test("redaction stays linear on large text without secrets", () => {
  const text = ["a ".repeat(250_000), ("secret".repeat(20) + " ").repeat(4_000), '"set-cookie": ["a",'.repeat(25_000)].join("\n")
  const start = process.hrtime.bigint()

  redact(text)

  const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6
  assert.ok(elapsedMs < 2000, `redaction took ${elapsedMs.toFixed(0)} ms`)
})
