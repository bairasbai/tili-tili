#!/usr/bin/env sh
# Репетиция восстановления (План §19.9).
#
# Копия, которую ни разу не разворачивали, — это не резервная копия,
# а файл. Скрипт делает то же, что придётся делать в аварии, и меряет
# время: цель RTO — четыре часа, и она проверяется, а не декларируется.
#
# Порядок ровно как в аварии:
#   1. взять копию — файл из $BACKUP_DIR (DUMP=…), а на плановой репетиции
#      без DUMP — свежий дамп боевой базы,
#   2. создать новую базу через ADMIN_URL, отказавшись от занятого имени,
#   3. проверить адрес новой базы и развернуть в неё копию,
#   4. убедиться, что схема на месте и данные читаются.
#
#   DATABASE_URL=postgres://source-host:5432/tili \
#   DUMP="$BACKUP_DIR/tili-<время>.dump" DRILL_DB=tili_restore \
#   ADMIN_URL=postgres://postgres:…@host:5432/postgres sh scripts/restore-drill.sh
set -eu

: "${DATABASE_URL:?нужен DATABASE_URL}"
DRILL_DB="${DRILL_DB:-tili_drill}"
ADMIN_URL="${ADMIN_URL:-$DATABASE_URL}"
WORK="${WORK:-${TMPDIR:-/tmp}}"
DUMP="${DUMP:-}"

# DATABASE_URL выбирает источник, ADMIN_URL — кластер и роль для новой базы.
# Разбираем имена до обращения к серверу.
database_name() {
  case "$1" in
    postgres://*/* | postgresql://*/*)
      printf '%s' "$1" | sed -e 's#^[^/]*//[^/]*/##' -e 's#[?].*$##'
      ;;
  esac
}
SOURCE_DB="$(database_name "$DATABASE_URL")"
ADMIN_DB="$(database_name "$ADMIN_URL")"
case "$ADMIN_DB" in
  '' | *[!A-Za-z0-9_-]*)
    echo "ОСТАНОВКА: укажите имя служебной базы в ADMIN_URL." >&2
    exit 2
    ;;
esac
case "$SOURCE_DB" in
  '' | *[!A-Za-z0-9_-]*)
    echo "ОСТАНОВКА: укажите имя исходной базы в DATABASE_URL." >&2
    exit 2
    ;;
esac
case "$DRILL_DB" in
  "$SOURCE_DB" | "$ADMIN_DB" | postgres | template0 | template1 | *[!A-Za-z0-9_]*)
    echo "ОСТАНОВКА: DRILL_DB=\"$DRILL_DB\" — исходная или служебная база либо недопустимое имя." >&2
    echo "Копия разворачивается только в отдельную базу, например DRILL_DB=tili_restore" >&2
    exit 2
    ;;
esac

# Файл копии проверяем до проверки прав и создания базы: не читается или не архив
# pg_dump — останавливаемся до создания базы.
if [ -n "$DUMP" ]; then
  if [ ! -r "$DUMP" ]; then
    echo "ОСТАНОВКА: копия \"$DUMP\" не найдена или не читается." >&2
    exit 2
  fi
  if ! pg_restore --list "$DUMP" >/dev/null; then
    echo "ОСТАНОВКА: \"$DUMP\" — не архив pg_dump (нужен --format=custom, как у backup.sh)." >&2
    exit 2
  fi
fi

# Проверьте права отдельной роли восстановления до съёма копии.
# Роль приложения может оставаться без права создавать базы.
if ! CAN_CREATE="$(psql -v ON_ERROR_STOP=1 -tAc "select rolcreatedb or rolsuper from pg_roles where rolname = current_user" "$ADMIN_URL" 2>/dev/null)"; then
  echo "ОСТАНОВКА: подключение или проверка прав через ADMIN_URL не удались." >&2
  exit 2
fi
if [ "$CAN_CREATE" != "t" ]; then
  echo "ОСТАНОВКА: роль без права CREATE DATABASE — шаг 2 невозможен." >&2
  echo "Укажите ADMIN_URL отдельной роли восстановления с правом CREATEDB на изолированном кластере." >&2
  exit 2
fi

START="$(date +%s)"

if [ -n "$DUMP" ]; then
  echo "1/4 беру копию $DUMP"
else
  # Без DUMP — плановая репетиция на свежем дампе. В аварии указывай файл из
  # $BACKUP_DIR: свежий дамп упавшей базы — не то, что нужно восстанавливать.
  umask 077
  mkdir -p -- "$WORK"
  drill_dir="$(mktemp -d "${WORK%/}/tili-drill.XXXXXXXX")"
  DUMP="$drill_dir/drill.dump"
  trap 'exit 1' HUP INT TERM
  trap 'rm -f -- "$DUMP"; rmdir -- "$drill_dir"' 0
  echo "1/4 снимаю свежую копию (DUMP не задан)"
  pg_dump --format=custom --no-owner --no-privileges --file="$DUMP" "$DATABASE_URL"
fi

echo "2/4 создаю чистую базу $DRILL_DB"
# Опции — ДО адреса базы: psql на Windows не переставляет аргументы, и опции
# после адреса молча отбрасываются («лишний аргумент игнорируется»); на Linux
# порядок безразличен. Роли из ADMIN_URL нужно право создавать тестовую базу.
if ! psql -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$DRILL_DB\"" "$ADMIN_URL" >/dev/null; then
  echo "ОСТАНОВКА: не удалось создать $DRILL_DB. Если имя занято, выберите новое." >&2
  exit 2
fi

TARGET_URL="$(printf '%s' "$ADMIN_URL" | sed "s#/[^/?]*\(?\|$\)#/$DRILL_DB\1#")"
TARGET_DB="$(psql -v ON_ERROR_STOP=1 -tAc 'select current_database()' "$TARGET_URL")"
if [ "$TARGET_DB" != "$DRILL_DB" ]; then
  echo "ОСТАНОВКА: подключение для восстановления ведёт в другую базу." >&2
  exit 2
fi

echo "3/4 разворачиваю копию"
# PostgreSQL откатит схему и данные вместе, если архив оборвётся на чтении.
pg_restore --dbname="$TARGET_URL" --no-owner --no-privileges --single-transaction --exit-on-error "$DUMP"

echo "4/4 сверяю"
TABLES="$(psql -tAc "select count(*) from information_schema.tables where table_schema='public'" "$TARGET_URL")"
MIGRATIONS="$(psql -tAc "select count(*) from pgmigrations" "$TARGET_URL")"
USERS="$(psql -tAc "select count(*) from users" "$TARGET_URL")"

ELAPSED=$(( $(date +%s) - START ))
echo "таблиц: $TABLES · миграций: $MIGRATIONS · пользователей: $USERS · время: ${ELAPSED}с"

# Пустая схема — самый частый вид «успешного» восстановления: команда
# отработала, файл прочитался, данных нет.
if [ "$TABLES" -lt 30 ] || [ "$MIGRATIONS" -lt 1 ]; then
  echo "ПРОВАЛ: схема развернулась не полностью"
  exit 1
fi

echo "репетиция пройдена; база $DRILL_DB оставлена для осмотра"
