#!/usr/bin/env sh
# Рендерит все C4-схемы *.d2 в SVG. Нужен только Docker.
# Шрифт Noto Sans: в шрифте D2 по умолчанию нет кириллицы в курсиве.
# Запуск: docs/diagrams/render.sh [png]
set -eu
cd "$(dirname "$0")"
ext="${1:-svg}"
for f in c4-*.d2; do
  docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD":/src -w /src terrastruct/d2:v0.10.1 \
    --font-regular fonts/NotoSans-Regular.ttf \
    --font-italic fonts/NotoSans-Italic.ttf \
    --font-bold fonts/NotoSans-Bold.ttf \
    --font-semibold fonts/NotoSans-Bold.ttf \
    "$f" "${f%.d2}.$ext"
done
