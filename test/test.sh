#!/bin/bash

# Runs an npm command inside ./test and checks that it exits with the expected code.
# Usage: sh test/test.sh "<npm args>" <expected exit code> ["<text the output must not contain>"]
#   e.g. sh test/test.sh test 16               -> 16 failing tests in the sample specs
#        sh test/test.sh "run requiredJiraKey" 104 "Missing jira key in at least one testcase"
#          -> 104 from the support file, before the end-of-spec fallback of the reporter can print that line

NPM_ARGS=$1
EXPECTED_EXIT_CODE=${2:-0}
FORBIDDEN_OUTPUT=$3

cd "$(dirname "$0")" || exit 1
TMP_DIR=$(mktemp -d) || exit 1
trap 'rm -rf "$TMP_DIR"' EXIT
# sh has no pipefail: the exit code of npm goes through a file, the output through tee
{ npm $NPM_ARGS 2>&1; echo $? > "$TMP_DIR/exit-code"; } | tee "$TMP_DIR/output"
EXIT_CODE=$(cat "$TMP_DIR/exit-code")

echo "Exit code: $EXIT_CODE (expected: $EXPECTED_EXIT_CODE)"

if [ -n "$FORBIDDEN_OUTPUT" ] && grep -qF -- "$FORBIDDEN_OUTPUT" "$TMP_DIR/output"; then
    printf 'The output contains "%s".\n' "$FORBIDDEN_OUTPUT"
    echo "Plugin failed."
    exit 1
fi

if [ "$EXIT_CODE" -eq "$EXPECTED_EXIT_CODE" ]; then
    echo "Tests passed successfully."
    exit 0
fi

echo "Plugin failed."
exit 1
