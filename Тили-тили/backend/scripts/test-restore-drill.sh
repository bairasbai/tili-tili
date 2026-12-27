#!/usr/bin/env sh
set -eu

script="$(cd "$(dirname "$0")" && pwd)/restore-drill.sh"
fixture="$(mktemp -d)"
trap 'rm -f -- "$fixture"/bin/psql "$fixture"/bin/pg_dump "$fixture"/bin/pg_restore "$fixture"/supplied.dump "$fixture"/work/drill_a.path "$fixture"/work/drill_b.path "$fixture"/work/drill_failure.path; rmdir -- "$fixture"/bin "$fixture"/work "$fixture"' 0
mkdir "$fixture/bin" "$fixture/work"
cat > "$fixture/bin/psql" <<'EOF'
#!/usr/bin/env sh
case "$*" in
  *rolcreatedb*) echo t ;;
  *'current_database()'*) printf '%s\n' "$DRILL_DB" ;;
  *information_schema*) echo 35 ;;
  *'count(*)'*) echo 1 ;;
esac
EOF
cat > "$fixture/bin/pg_dump" <<'EOF'
#!/usr/bin/env sh
set -eu
for arg do
  case "$arg" in --file=*) output="${arg#--file=}" ;; esac
done
printf '%s\n' "$output" > "$WORK/$DRILL_DB.path"
printf '%s\n' "fixture" > "$output"
[ "${FAIL_DUMP:-0}" = 0 ]
EOF
cat > "$fixture/bin/pg_restore" <<'EOF'
#!/usr/bin/env sh
for arg do last="$arg"; done
test "$(cat "$last")" = fixture
EOF
chmod +x "$fixture/bin/psql" "$fixture/bin/pg_dump" "$fixture/bin/pg_restore"
export PATH="$fixture/bin:$PATH" WORK="$fixture/work"
export DATABASE_URL=postgresql://fixture.invalid/source ADMIN_URL=postgresql://fixture.invalid/admin

DRILL_DB=drill_a DUMP= sh "$script" & first=$!
DRILL_DB=drill_b DUMP= sh "$script" & second=$!
wait "$first"
wait "$second"
a="$(cat "$WORK/drill_a.path")"
b="$(cat "$WORK/drill_b.path")"
[ "$a" != "$b" ]
[ ! -e "$(dirname "$a")" ]
[ ! -e "$(dirname "$b")" ]

if DRILL_DB=drill_failure DUMP= FAIL_DUMP=1 sh "$script"; then exit 1; fi
failed="$(cat "$WORK/drill_failure.path")"
[ ! -e "$(dirname "$failed")" ]

printf 'fixture\n' > "$fixture/supplied.dump"
DRILL_DB=drill_supplied DUMP="$fixture/supplied.dump" sh "$script"
test "$(cat "$fixture/supplied.dump")" = fixture
printf '%s\n' 'Restore drill isolates and cleans temporary dumps'
