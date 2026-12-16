#!/bin/sh
# PostToolUse hook for Edit|Write: formats and lints the file Claude just changed.
# Exit 2 sends stderr back to Claude, so remaining lint errors get fixed in the same turn.
set -u

root=${CLAUDE_PROJECT_DIR:-$(pwd)}
bin="$root/node_modules/.bin"
[ -x "$bin/prettier" ] || exit 0 # deps not installed yet

# stdin is the hook JSON; node instead of jq, it is always here.
file=$(node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const i=JSON.parse(s);process.stdout.write(i.tool_input?.file_path??"")})')

case "$file" in
  "$root"/node_modules/* | "$root"/dist/* | "$root"/drizzle/* | */package-lock.json) exit 0 ;;
  "$root"/*) ;;
  *) exit 0 ;; # outside the project
esac

case "$file" in
  *.ts | *.mjs | *.js | *.json) ;;
  *) exit 0 ;; # docs are not Prettier-formatted on purpose
esac
[ -f "$file" ] || exit 0

cd "$root" || exit 0
"$bin/prettier" --write --log-level warn "$file" >&2 || exit 2

case "$file" in
  *.ts | *.mjs | *.js)
    # Unfixable problems go to stderr -> Claude.
    "$bin/eslint" --fix --max-warnings 0 --no-warn-ignored "$file" >&2 || exit 2
    ;;
esac
exit 0
