#!/bin/sh
# Fails if src/db/schema.ts has changes without a migration in ./drizzle.
# Generates into a temp copy, so the working tree is never touched.
set -eu

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

cp -R drizzle "$tmp/drizzle"
# drizzle-kit check prepends "./" to --out, so an absolute path breaks once meta/ exists: pass a relative one.
copy=$(node -e 'console.log(require("path").relative(process.cwd(), process.argv[1]))' "$tmp/drizzle")
# Both commands create drizzle/meta when it is missing: point them at the copy.
npx drizzle-kit check --dialect postgresql --out "$copy"
out=$(npx drizzle-kit generate --dialect postgresql --schema ./src/db/schema.ts --out "$copy" 2>&1)
echo "$out"
if ! echo "$out" | grep -q 'No schema changes'; then
  echo 'db:check: src/db/schema.ts differs from migrations, run `npm run db:generate`' >&2
  exit 1
fi
