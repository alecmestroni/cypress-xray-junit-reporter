"use strict"
// Report file names across the specs of one run. Run with `npm run test:unit`.

const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("fs")
const os = require("os")
const path = require("path")

const root = path.join(__dirname, "..", "..")
// The mocha of the reporter, not the one the Cypress test project may install under test/node_modules.
// mocha 12 is an ES module: require() returns its namespace on Node 22, the Mocha class on Node 24 and later
const mochaExports = require(require.resolve("mocha", { paths: [root] }))
const Mocha = mochaExports.default ?? mochaExports
const Reporter = require(root)

// Cypress loads the reporter once and creates one instance per spec: each spec is its own mocha run here.
// Cypress also sets the spec path on the root suite, which is where the reporter reads it.
async function runSpec(specFile, title, reporterOptions) {
  const mocha = new Mocha({ reporter: Reporter, reporterOptions })
  mocha.suite.file = specFile
  const suite = Mocha.Suite.create(mocha.suite, title)
  suite.addTest(new Mocha.Test(`${title} testcase`, () => {}))
  await new Promise((resolve) => mocha.run(resolve))
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cypress-xray-junit-reporter-"))
}

test("a static mochaFile keeps the report of every spec", async () => {
  const dir = tempDir()
  const options = { mochaFile: path.join(dir, "results.xml"), xrayMode: false, shortenLogMode: true }

  await runSpec(path.join(dir, "first.cy.js"), "first spec", options)
  await runSpec(path.join(dir, "second.cy.js"), "second spec", options)

  assert.deepEqual(fs.readdirSync(dir).filter((file) => file.endsWith(".xml")).sort(), ["results-2.xml", "results.xml"])
  assert.match(fs.readFileSync(path.join(dir, "results.xml"), "utf8"), /first spec testcase/)
  assert.match(fs.readFileSync(path.join(dir, "results-2.xml"), "utf8"), /second spec testcase/)
})

test("two specs with the same file name in different folders get two reports", async () => {
  const dir = tempDir()
  const options = { mochaFile: path.join(dir, "[suiteFilename].xml"), xrayMode: false, shortenLogMode: true }

  await runSpec(path.join(dir, "a", "same.cy.js"), "spec in a", options)
  await runSpec(path.join(dir, "b", "same.cy.js"), "spec in b", options)

  assert.match(fs.readFileSync(path.join(dir, "same.cy.js.xml"), "utf8"), /spec in a testcase/)
  assert.match(fs.readFileSync(path.join(dir, "same.cy.js-2.xml"), "utf8"), /spec in b testcase/)
})

test("the same spec run again (cypress open) overwrites its own report", async () => {
  const dir = tempDir()
  const options = { mochaFile: path.join(dir, "results.xml"), xrayMode: false, shortenLogMode: true }
  const spec = path.join(dir, "first.cy.js")

  await runSpec(spec, "first run", options)
  await runSpec(spec, "second run", options)

  assert.deepEqual(fs.readdirSync(dir).filter((file) => file.endsWith(".xml")), ["results.xml"])
  assert.match(fs.readFileSync(path.join(dir, "results.xml"), "utf8"), /second run testcase/)
})
