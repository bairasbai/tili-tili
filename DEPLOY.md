# Выкладка — чеклист первого и каждого следующего выпуска

Для работы на своём компьютере используйте [локальный состав с управляемыми файлами](deploy/local-media/README.md).
Его launcher и тома отделены от production. Статус функций, локальной приёмки и
проверок перед выпуском ведётся в [плане развития](tasks/wedding-platform-master-plan/delivery.md).

Перед выпуском сверяйтесь с [условиями приёмки](RELEASE-BLOCKERS.md).
При аварии используйте [инструкцию эксплуатации](RUNBOOK.md).

[Состав выпуска](deploy/docker-compose.prod.yml) запускает `web` (nginx,
статика PWA, SPA-fallback и прокси `/api`), `api` (Fastify) и `redis`.
Подключение к PostgreSQL задаёт `DATABASE_URL`. Профиль `localdb` может
поднять PostgreSQL 16 в Compose. Веб-сборка обращается к `/api` на своём
домене. Укажите этот origin в `CORS_ORIGINS`, обязательной настройке
[конфигурации production](Тили-тили/backend/src/config.ts).

---

## 0. Что нужно до начала

| Что | Зачем | Где |
|---|---|---|
| Сервер с Docker Compose | запуск контейнеров | [RUNBOOK §0](RUNBOOK.md#0-где-что-физически-лежит) — записать локацию |
| PostgreSQL 16 | данные и строка `DATABASE_URL` | выбранное окружение выпуска |
| Домен и TLS | HTTPS для PWA и Web Push, `wss://` для чатов | балансировщик либо TLS-прокси на хосте |
| Node 22 и pnpm 10.34.5, если сборка вне Docker | версии сборки и проверок | [CI](.github/workflows/ci.yml) |
| Настройки внешних служб | вход, доставка и файлы | [Условия выпуска](RELEASE-BLOCKERS.md) |

## 1. Переменные окружения — порядок включения

Файл `Тили-тили/backend/.env` создаётся по [шаблону](Тили-тили/backend/.env.example)
и передаётся в контейнер `api` через `env_file`. Обязательные параметры
проверяются в [конфигурации сервера](Тили-тили/backend/src/config.ts).

Параметры Compose `WEB_PORT`, `TRUST_PROXY` и `VITE_VAPID_PUBLIC_KEY`
задавайте в окружении команды Compose.
Для первого запуска профиля `localdb` с пустым томом задайте там же
непустой `POSTGRES_PASSWORD`. Его проверяет контейнер PostgreSQL
при инициализации. Для этого профиля в `DATABASE_URL` используйте
хост `db` и порт `5432` внутри сети Compose. База и пользователь должны
соответствовать `POSTGRES_DB` и `POSTGRES_USER` (по умолчанию `tili`).
Используйте пароль `POSTGRES_PASSWORD`, закодировав его специальные символы
по правилам URL.

| Шаг | Переменные | Без них |
|---|---|---|
| **обязательно для запуска** | `NODE_ENV=production`, `DATABASE_URL`, `REDIS_URL` (в Compose задан), `JWT_ACCESS_SECRET` и `JWT_REFRESH_SECRET` (разные, ≥32 знаков), `CORS_ORIGINS` | сервер сообщает об отсутствующей настройке |
| **перед выпуском** | `POLICY_VERSION` согласуйте с редакцией и клиентом. `TRUST_PROXY` в Compose по умолчанию равен 1 для nginx. За дополнительным балансировщиком укажите фактическое число прокси | версия участвует в проверке согласия, число прокси определяет обработку адреса клиента |
| **вход** | `SMS_PROVIDER=smsaero`, `SMSAERO_EMAIL`, `SMSAERO_KEY`, `SMSAERO_SIGN` | в production сервер не стартует: код входа некому отправить |
| управляемые файлы | `MEDIA_S3_ENDPOINT`, `MEDIA_S3_REGION`, `MEDIA_S3_BUCKET`, `MEDIA_S3_ACCESS_KEY`, `MEDIA_S3_SECRET_KEY`, `MEDIA_DELIVERY_BASE_URL`, `MEDIA_SCAN_HOST`, `MEDIA_SCAN_PORT`, `MEDIA_S3_POST_MAX_SECONDS`. Приватный bucket, ClamD и проверка по [RUNBOOK §9](RUNBOOK.md#9-управляемые-файлы-включение-и-восстановление) | Новые загрузки портфолио, кадров альбома, PDF договора и файлов сдачи доступны после полной настройки и проверки прав для каждого сценария. При пустой конфигурации загрузки отключены, при частичной API откажется стартовать. Старые переменные `S3_*` используются отдельным адаптером |
| чеки оплат | `RECEIPTS_STORAGE=db` (решение владельца, ревью 018 BB-01); квоты `RECEIPTS_MAX_PER_WEDDING`, `RECEIPTS_MAX_BYTES_PER_WEDDING` | загрузка подтверждения оплаты отвечает 501 `storage_not_configured`, экран говорит это словами; уже загруженные файлы читаются и удаляются |
| push | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` ([генератор](Тили-тили/backend/scripts/gen-vapid.mjs)). Настройки приложения получают публичный ключ через `GET /notifications/channels` | подписка отвечает 501 `push_not_configured`, уведомления видны в приложении |
| Тиль | `TILLY_PROVIDER=openrouter` и `TILLY_API_KEY` либо провайдер `ollama` ([настройка](Тили-тили/backend/README.md#тиль-провайдеры-модели)) | Тиль работает в режиме без подключённой модели |
| наблюдение | `SENTRY_DSN` | выгрузка ошибок в Sentry отключена |
| пределы | `OTP_*`, `RATE_LIMIT_PER_SECOND`, `RATE_LIMIT_WINDOW_SECONDS` (окно, по умолчанию 10 с), `ALBUM_MAX_PER_GUEST`, `CONTRIBUTIONS_MAX_PER_GUEST`, `RESERVATIONS_MAX_PER_GUEST`, `COLD_OUTREACH_PER_DAY`, `WEDDING_ARCHIVE_DAYS` | значения по умолчанию из `.env.example` — менять только осознанно |

Redis включается вместе с составом и обязателен в production: без него нет
ограничителя запросов, фоновых задач (push, уборка архива и удалённых
аккаунтов, дайджесты, напоминания о брони) и живого канала между процессами.

## 2. База: миграции

Для PostgreSQL, доступной с хоста, установите зависимости и выполните
миграции из `Тили-тили/backend`.

```bash
cd Тили-тили/backend
corepack pnpm@10.34.5 install --frozen-lockfile --node-linker=hoisted
# Чистая установка в выделенной тестовой БД выбранной версии.
corepack pnpm@10.34.5 run migrate:fresh
# Обновление целевой БД после проверки резервной копии и репетиции.
corepack pnpm@10.34.5 run migrate up
```

`migrate:fresh` проверяет чистую установку в схеме `tili_fresh` и удаляет эту
схему после проверки. Подтверждённые версии и результаты перечислены в
[репетициях T023](tasks/wedding-platform-master-plan/delivery.md#приёмка-миграций-после-309-и-311).

Для профиля `localdb` запустите базу и выполните миграции внутри сети
Compose, из каталога `deploy`.

```bash
docker compose -f docker-compose.prod.yml --profile localdb up -d --wait db &&
docker compose -f docker-compose.prod.yml --profile localdb run --rm -T --build --no-deps migrate
```

Одноразовый контейнер `migrate` использует ту же настройку `DATABASE_URL`,
что и `api`. Compose ждёт готовности PostgreSQL принимать TCP-подключения.
Порт PostgreSQL остаётся внутри сети Compose.

Если обновление возвращает ненулевой код, остановите выкладку. Для отката
с данными используйте проверенную процедуру [восстановления](RUNBOOK.md#4-нужно-восстановить-данные).

## 3. Домен и TLS

TLS завершается перед nginx состава. Внешний HTTPS-прокси направляет запросы
на `WEB_PORT` (по умолчанию 80). При цепочке из балансировщика и nginx
используется `TRUST_PROXY=2`. Для проверки после выкладки подставьте свой домен.

## 4. Запуск

```bash
cd deploy
# До запуска подготовьте backend/.env по §1 и проверьте целевые подключения.
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps                     # api — healthy (иначе см. логи)
docker compose -f docker-compose.prod.yml logs api --tail=50
```

При использовании `localdb` добавьте `--profile localdb` во все три команды
после успешного завершения миграций из §2.

`api` считается живым по `/health/ready` — 503, пока база или Redis
недоступны, и `web` не поднимается раньше него.

## 5. Проверка после выкладки (10 минут)

| # | Что | Ожидание |
|---|---|---|
| 1 | `curl -s https://tili-tili.ru/api/health` | `{"status":"ok",…}` |
| 2 | `curl -s -o /dev/null -w '%{http_code}' https://tili-tili.ru/api/health/ready` | `200` (`503` — база или Redis) |
| 3 | Прямой заход `https://tili-tili.ru/wedding/guests` в чистом браузере | открывается приложение, маршрут обрабатывает SPA |
| 4 | `curl -sI https://tili-tili.ru/assets/` любого файла из `index.html` | `Cache-Control: … immutable`; `curl -sI …/sw.js` → `no-cache` |
| 5 | `curl -sI https://tili-tili.ru/` | `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` — тот же набор на `/assets/…`, `/sw.js`, `/manifest.webmanifest` (ERR-0283: каждый static location несёт их сам, nginx не наследует `add_header` частично) |
| 6 | Вход по SMS с настоящего номера | код приходит; в логе `api` нет кода (он есть только без провайдера) |
| 7 | Чат: открыть переписку на двух устройствах, написать | реплика приходит без перезагрузки (WebSocket через `/api/chats/{id}/ws`; при обрыве — опрос) |
| 8 | Панель `/admin` сотрудником (`users.is_staff = true` руками в базе для первого сотрудника) | дашборд показывает показатели, не нули (R-178) |
| 9 | `RUNBOOK.md` §0 | заполнить локации ресурсов из панели Timeweb с датой |

## 6. Резервные копии и восстановление

[backup.sh](Тили-тили/backend/scripts/backup.sh) сохраняет дамп базы в
`BACKUP_DIR`. `KEEP_DAYS` по умолчанию равен 30. Репетицию восстановления
до выпуска и порядок повторов смотрите в [RUNBOOK](RUNBOOK.md#4-нужно-восстановить-данные).
Управляемые файлы требуют [совместного восстановления базы и объектов](RUNBOOK.md#9-управляемые-файлы-включение-и-восстановление).

## 7. Обновление

Выберите проверенную версию выпуска и рабочую папку с этой версией.
Перед миграцией проверьте подключение, резервную копию и совместимость
предыдущей версии API во время обновления.

```bash
cd Тили-тили/backend && corepack pnpm@10.34.5 run migrate up && cd ../../deploy
docker compose -f docker-compose.prod.yml up -d --build
```

Для `localdb` выполните команды профиля из §2. После успешной миграции
запустите `docker compose -f docker-compose.prod.yml --profile localdb up -d --build`.

Миграции — до пересборки `api`: новый код ждёт новую схему, а не наоборот
(все миграции пишутся совместимыми с предыдущей версией кода на время выката).
Если прежний код совместим с текущей схемой, соберите контейнеры с прежнего
тега, сохранив схему и пропустив шаг миграций. Совместимость проверьте на
копии перед переключением.

При несовместимости определите, какие записи появились после резервной
копии, и проверьте восстановление БД и файлов в отдельной среде. На
заполненной базе используйте `migrate down` только для проверенного
перехода, который сохраняет её данные. Например, откат миграции
`1761600000000_family_guest_parties` может завершиться успешно и потерять
принадлежность именованного гостя к семье. Для такой базы используйте
совместимый код или репетицию восстановления. [Порядок восстановления](RUNBOOK.md#4-нужно-восстановить-данные) ·
[Результаты T023](tasks/wedding-platform-master-plan/delivery.md#приёмка-миграций-после-309-и-311)

## 8. Наблюдение и проверки выпуска

[CI](.github/workflows/ci.yml) проверяет типы, тесты, линт, сборку и
серверные сценарии. [Сводка оператора](RUNBOOK.md#сводка-оператора-wp16)
описывает наблюдение за API, очередью и копиями. Проверки доставки тревог
и восстановления на стенде перечислены в [отчёте WP16](tasks/wedding-platform-master-plan/WP16-RELEASE-REPORT.md).
