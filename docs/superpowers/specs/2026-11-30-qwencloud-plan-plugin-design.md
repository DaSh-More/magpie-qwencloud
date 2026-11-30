# Qwen Cloud Token Plan — плагин magpie с браузерной авторизацией (CDP)

Дата: 2026-11-30
Статус: на утверждение

## Зачем

В magpie уже добавлен провайдер `qwencloud-token-plan` (API-ключ, 16 моделей,
`billing: plan`), но окна расхода (usage) не читаются: встроенный в magpie
механизм чтения Qwen Token Plan заточен под китайскую платформу `qianwenai.com`
(device-flow `t.qianwenai.com`, шлюз `cs-data.qianwenai.com/cli/api.json`), а
аккаунт пользователя — международный `qwencloud.com`. В бинарнике magpie нет ни
международного шлюза `ap-southeast-1-cs-data.qwencloud.com`, ни поля
`per1MonthPercentage`, поэтому встроенный вход этот usage не прочитает.

Хочется: отдельная авторизация для чтения usage, которую легко повторить, когда
сессия протухнет. Идеал пользователя — плагин открывает страницу, пользователь
авторизуется как обычно, плагин забирает сессию. Без копипасты Cookie.

## Цели

- Окно расхода Token Plan (Month, % использовано + время сброса) видно в magpie
  рядом с другими подписками (как `kimi/plan`), в UI/`magpie accounts`/`quotas.json`.
- Вход: плагин открывает браузерную страницу логина консоли, пользователь входит
  сам (SSO/капча работают как обычно), плагин забирает сессию автоматически.
- Переавторизация — одна команда (`magpie plugin login …`); окно открывается уже
  залогиненным (постоянный профиль), плагин просто обновляет cookie.
- При протухании сессии magpie помечает вход истёкшим и алертит; повторный вход
  возвращает чтение.

## Не-цели / анти-цели

- НЕ обслуживать модели плагином — модели уже served пресетным API-ключом
  провайдера; плагин добавляет только вход + usage.
- НЕ трогать основной браузерный профиль пользователя (выделенный профиль).
- НЕ автоматизировать SSO/капчу — пользователь логинится вручную.
- НЕ хранить API-ключ провайдера в плагине и не читать его.
- НЕ читать cookie из реального браузера пользователя (хрупко, отвергнуто).

## Ограничения (проверено)

- Международный usage-эндпоинт требует console Cookie + `sec_token`; API-ключ
  провайдера для usage не годится (naas-хост: все usage-пути 404; шлюз без cookie
  → `BailianGateway.Login.NotLogined`). Проверено вживую.
- У международной консоли нет OAuth/device-flow и loopback-callback (в отличие от
  kiro/китайского Qwen) — сессию можно взять только из браузера.
- Session-cookie HttpOnly → `document.cookie` не годится; CDP
  `Storage.getCookies` читает и HttpOnly.
- `sec_token` лежит в `window.ALIYUN_CONSOLE_CONFIG.SEC_TOKEN` на любой странице
  консоли; обновляется через `GET https://home.qwencloud.com/tool/user/info.json`
  → `data.secToken`. Живёт в рамках сессии.
- Chromium-браузеры есть: `/usr/bin/chromium`, `/usr/bin/vivaldi`. CDP
  (`--remote-debugging-port`) поддерживают оба. Новых зависимостей не нужно.
- Плагины magpie (Bun/JS) умеют: спавнить процессы (`node:child_process`),
  поднимать HTTP-listener (`node:http`), хранить креды per-provider
  (`client.auth.set`), объявлять `auth.methods[].authorize`, `usage(getAuth)`,
  `config.provider[id]`. Подтверждено по плагину kiro.
- Usage-ответ (из HAR): `data.DataV2.data.data.per1MonthPercentage` (доля
  использованного 0–1, полный double) + `per1MonthResetTime` (ms epoch). У
  недельных планов — `per1WeekPercentage`/`per1WeekResetTime`. 5-часовое окно
  международный usage-API не отдаёт (в HAR и во фронте только month/week) →
  репортим Month (или Week).

## Подходы

1. **Управляемый браузер (CDP) — ВЫБРАН.** Плагин спавнит Chromium/Vivaldi с
   выделенным постоянным профилем и debug-портом, открывает логин консоли,
   пользователь входит, плагин читает cookie через CDP и берёт `sec_token` прямо
   со страницы (`Runtime.evaluate`). Ровно сценарий пользователя; надёжно;
   постоянный профиль → почти мгновенная переавторизация. Цена: отдельное окно,
   CDP-обвязка (~200 строк).
2. Чтение cookie из реального браузера (Vivaldi SQLite + расшифровка через
   keyring). Отвергнут: хрупко (шифрование/профиль/блокировка БД), не «открывает
   страницу», читает реальный профиль.
3. OAuth loopback как у kiro. Невозможно: у международной консоли нет
   OAuth/callback.

## Дизайн

### Структура плагина

Один пакет `magpie-qwencloud` (OpenCode-provider-plugin, как kiro), грузится
`magpie plugin add ./path`. Экспорт `async function QwenCloudPlugin({client, magpie})`:

- `auth.provider = "qwencloud-token-plan"` (тот же id, что у пресета).
- `auth.methods = [{ type: "oauth", label: "Qwen Cloud console (browser)",
  authorize: cdpSignIn }]`.
- `auth.usage(getAuth)` → окна (см. ниже).
- `auth.refresh` — обновление `sec_token` при необходимости (не cookie).
- `config(config)` — сохраняет существующие настройки провайдера (`...was`),
  models/api/key пресета не трогает; loader НЕ предоставляем (модели served
  пресетным ключом).
- `provider.models` — не переопределяем.

### Вход (cdpSignIn)

1. Найти Chromium-бинарь (`chromium`, `vivaldi`, `google-chrome` по PATH).
2. Запустить с `--user-data-dir=<storage>/browser-profile`
   `--remote-debugging-port=<свободный порт>` `--no-first-run`
   `--no-default-browser-check` `--new-window`
   `https://home.qwencloud.com/analytics/token-plan/individual?region=ap-southeast-1`.
   Не залогинен → редирект на SSO; пользователь входит сам.
3. Дождаться `http://127.0.0.1:<port>/json/version` → `webSocketDebuggerUrl`,
   открыть CDP WebSocket.
4. Ждать завершения входа: поллить `Runtime.evaluate`
   `window.ALIYUN_CONSOLE_CONFIG` — признак авторизации: `CURRENT_PK` непустой и
   `SEC_TOKEN` не `"0"`. Таймаут ~5 мин, отмена через `magpie plugin login` cancel.
   (Детект по конфигу страницы, а не по имени cookie — имена session-cookie в
   HAR вырезаны; конфиг надёжнее.)
5. Снять cookie для домена консоли через `Storage.getCookies` → собрать заголовок
   `Cookie`. `sec_token` и `CURRENT_PK`/`ACCOUNT_NAME` взять из того же
   `ALIYUN_CONSOLE_CONFIG` (без отдельного запроса).
6. `client.auth.set({path:{id}, body:{type:"oauth", cookie, secToken,
   region:"ap-southeast-1", account, expires:0}})`. Закрыть браузер (профиль
   остаётся для следующего входа).

### Чтение usage (auth.usage)

- `getAuth()` → `{cookie, secToken, region}`. Нет → `{error:"not signed in",
  signIn:"kept"}`.
- POST `https://ap-southeast-1-cs-data.qwencloud.com/data/api.json?product=sfm_bailian&action=IntlBroadScopeAspnGateway&api=zeldaHttp.apikeyMgr.%2Ftokenplan%2Fpersonal%2Fapi%2Fv2%2Fusage`
  с `Cookie`, form-body `product/action/sec_token/region/params={Api,Data:{cornerstoneParam},V:"1.0"}`
  (точно как в HAR; готовый скрипт-референс `qwen-usage.sh`).
- `per1MonthPercentage` (или `per1WeekPercentage`) → окно
  `{name:"Month"|"Week", used: p*100, resetsAt: ISO(per1MonthResetTime)}`.
  Ответ `{user: account, plan, windows:[…], signIn:"renewed"}`.
- `sec_token` протух → обновить через `/tool/user/info.json` (с cookie) и
  повторить; cookie протухла (`NotLogined`) → `{error, signIn:"expired"}` →
  magpie алертит, строка предлагает Sign in again.

### Переавторизация

`magpie plugin login qwencloud-token-plan` → cdpSignIn снова. Постоянный профиль
уже залогинен → окно открывается на консоли, плагин сразу снимает свежие cookie.
`magpie plugin logout qwencloud-token-plan` — забыть вход.

### Размещение

Плагин — отдельный репозиторий `~/projects/magpie-qwencloud` (создаётся на
этапе реализации). Док сейчас в workspace потока.

## Решения, принятые мной (builder calls)

- Детект завершения входа по `ALIYUN_CONSOLE_CONFIG` (CURRENT_PK/SEC_TOKEN), а не
  по имени session-cookie.
- `sec_token` берём со страницы через CDP `Runtime.evaluate` (без отдельного
  запроса при входе); при чтении usage обновляем через `/tool/user/info.json`.
- Окно только Month/Week (5h международный API не отдаёт).
- Профиль браузера постоянный, выделенный; браузер закрывается после снятия
  cookie.

## Что осталось builder'у / spike

- **Привязка к существующему пресетному провайдеру (главная неопределённость).**
  Шаг 1 реализации — микро-spike: пустой плагин с `auth.provider =
  "qwencloud-token-plan"` + `config` merge → проверить, что magpie принимает
  плагинный вход/usage поверх пресетного ключа и модели продолжают served
  ключом. Если same-id конфликтует — fallback: отдельный usage-only провайдер
  `qwencloud-plan` (`models: none`), окна показываются отдельной карточкой.
- Точный form-body и заголовки usage-запроса — из HAR (готово в `qwen-usage.sh`).
- Выбор свободного порта и ожидание CDP — стандартные.

## Проверка

- `magpie plugin add ./magpie-qwencloud` грузится; `magpie plugin login
  qwencloud-token-plan` открывает браузер; после входа окно Month появляется в
  `magpie accounts` / `quotas.json` / UI.
- Значение `used` совпадает с `per1MonthPercentage*100` из консоли.
- Повторный `login` обновляет cookie без полного логина (постоянный профиль).
- Протухшая cookie → `signIn:"expired"`, алерт, повторный вход чинит.
- Модели провайдера по-прежнему served пресетным ключом (плагин их не трогает).
## Мульти-аккаунт (уточнение пользователя)

Провайдер magpie держит несколько ключей/аккаунтов → плагин поддерживает
несколько console-сессий. magpie хранит аккаунты плагина по `accountId` в body
креда; `usage(getAuth)` вызывается по каждому аккаунту.

- `cdpSignIn` возвращает `accountId = String(CURRENT_PK)` (стабильный id) и
  `account = ACCOUNT_NAME || CURRENT_PK` (имя). Плагин кладёт их в кред
  (`client.auth.set`), magpie разводит аккаунты по `accountId`.
- **Свежий профиль браузера на каждый вход** (`mkdtempSync login-*`, очистка
  после). Хост не передаёт аккаунт в `authorize` плагина (только `inputs`),
  поэтому пер-аккаунтный постоянный профиль при входе не выбрать. Следствие:
  переавторизация = полный логин (не мгновенный refresh как у single-account
  постоянного профиля). Это цена корректного мульти-аккаунта. Возможное
  улучшение позже — select-prompt выбора аккаунта для reuse профиля.
- Тесты: `accountOf`, свежий профиль на каждый вход, проброс `accountId` в кред.

## Пер-аккаунтные профили (реализовано)

Каждый аккаунт хранит свой постоянный профиль `profiles/<accountId>`.
Sign-in prompt «Which account?» (select, getter `options` читает каталог
профилей при каждом входе — список всегда свежий) предлагает существующие
аккаунты + «➕ New account».

- Выбор существующего аккаунта → reuse его профиля (браузер уже залогинен →
  мгновенное обновление cookie).
- «New account» → свежий профиль; после логина профиль переезжает под
  `profiles/<accountId>` (фактически вошедшего аккаунта).
- Хелперы: `accountOptions`, `chooseProfile`, `persistProfile`; `cdpSignIn`
  принимает `account`. Отмена до сохранения чистит временный профиль;
  постоянный профиль не удаляется.
- Проверено: prompt работает в magpie CLI («Which account? 1. ➕ New account»),
  reuse выбирает `profiles/<accountId>`. 33/33 тестов.

## Фикс: session-cookie и мгновенная переавторизация (проверено вживую)

Причина, почему reuse профиля просил полный логин: auth-cookie консоли
(`login_qwencloud_ticket`, `login_aliyunid_pk`, `account_info_switch`, `sca`,
`atpsida`) — **session-scoped**: умирают при закрытии браузера и не пишутся на
диск профиля. Поэтому один только профиль логин не сохранял.

Решение: хранить полные cookie-объекты per-account (`profiles/<accountId>/
qw-cookies.json`) и **инжектить их через CDP `Network.setCookie` при reuse**,
затем `Page.navigate` на консоль. Не зависит от записи session-cookie на диск.

Также исправлена форма результата входа под хост magpie:
- `authorize` возвращает `{method:"auto", url:"", instructions, callback}` (не
  кред напрямую); хост зовёт `callback()`.
- `callback` возвращает `{type:"success", provider, refresh:"", ...cred,
  expires:0}` — `refresh:""` обязателен (хостовый `keptAs` иначе «gave nothing
  to keep»); хост сам сохраняет кред (`client.auth.set` больше не нужен).
- Отмена → `{type:"failed", error}`.

Проверено вживую: выбор аккаунта → reuse → инжект cookie → «✓ signed in» за
~2.9с без ручного логина. 34/34 тестов.

## Связка ключ + console-аккаунт (проактивный routing)

Цель: аккаунт = API-ключ + console-сессия; routing по аккаунтам знает остаток
плана и переключает проактивно (до 429).

- `auth.loader(getAuth)`: если у аккаунта есть `key` → `{baseURL: maas
  compatible-mode, apiKey: auth.key}` — инференс обслуживается ключом аккаунта.
  Без ключа → `{}` (аккаунт только usage).
- Sign-in prompt: select «Which account?» + text «API key (sk-…)». `authorize`
  кладёт `key: inputs.apiKey` в кред рядом с cookie/secToken/accountId.
- `usage` по-прежнему читает план по cookie аккаунта.
- Миграция: пер-вход в каждый аккаунт с его ключом (console мгновенный через
  профиль), убрать пресетные ключи провайдера, `routing=usage|drain` по аккаунтам.
- Инференс и остаток теперь у одного аккаунта → routing выбирает по остатку.

## Итог связки (проверено вживую)

Плагин регистрирует СВОЙ провайдер `qwencloud-token-plan-plugin` (host
добавляет `-plugin` к id), с 15 моделями из встроенного каталога (`config.models`)
— без пресетного API-ключа.

- Аккаунт = API-ключ + console-сессия: `loader` отдаёт `{baseURL: maas,
  apiKey: auth.key}` → инференс идёт ключом аккаунта.
- `usage` читает план по cookie того же аккаунта → routing видит остаток.
- `routing=usage`: magpie выбирает аккаунт с наибольшим остатком.

Проверено: запросы к `qwencloud-token-plan-plugin/qwen3.8-flash` отвечают 200,
`usage.jsonl` host = `qwencloud-token-plan as 5152996063180972` (аккаунт с
остатком 95%), исчерпанный `5365894871494300` (100%) не используется.

Пресетный `qwencloud-token-plan` (на ключах) остаётся отдельным провайдером —
реактивный резерв; чтобы пользоваться проактивом, выбирайте модели
`qwencloud-token-plan-plugin/*`.

## Генерация картинок (реализовано и проверено)

Ошибка первого исследования: генерация ищется не на OpenAI-совместимом пути
(`/compatible-mode/v1/images/generations` → 404), а на нативном Model Studio:

- Картинки: `POST /api/v1/services/aigc/multimodal-generation/generation`
  (синхронно, `output.choices[0].message.content[].image` → URL на OSS).
- Видео: `POST /api/v1/services/aigc/video-generation/video-synthesis`
  (`X-DashScope-Async: enable` → task_id) + `GET /api/v1/tasks/{id}` →
  SUCCEEDED + video_url.

Реализация в плагине: `config.models` добавляет 3 image-модели
(`qwen-image-3.0-pro`, `wan2.7-image`, `wan2.7-image-pro`) с
`modalities: {input:["text"], output:["image"]}`; `loader.fetch` перехватывает
`/images/generations`, зовёт Model Studio и отвечает в форме OpenAI
`{created, data:[{url}]}`; остальные запросы пробрасываются на `MAAS`
(`/v1` отрезается) или `ANTHROPIC` для `/v1/messages`.

Проверено вживую: `POST /v1/images/generations` через gateway → 200 за 68с,
PNG 2400×1792 (через аккаунт 5152996063180972).

Видео: magpie маршрутизирует `/v1/videos` только к Grok/xAI, поэтому видео
через magpie недоступно; нативный путь maas работает (task → SUCCEEDED).

## Аккаунты называются email (реализовано)

Консоль Qwen Cloud не отдаёт email ни в `ALIYUN_CONSOLE_CONFIG`
(`ACCOUNT_NAME`/`ACCOUNT_PRINCIPAL_NAME` пустые), ни в `/tool/user/info.json`
(только secToken). Email есть у Account Center:

`POST https://home.qwencloud.com/data/api.json?product=AccountCenter&action=QueryBasicSettings`
(тело `product=AccountCenter&action=QueryBasicSettings&sec_token=…`) →
`data.Data.SecurityEmail`.

Запрос идёт **из самой страницы** через CDP `Runtime.evaluate` (same-origin,
её cookie): плагин может стоять за прокси, который не достаёт консоль.

- `accountId` аккаунта = email (профиль браузера тоже называется email'ом),
  email не получен → старый id (`CURRENT_PK`).
- Хелпер `src/account.mjs: fetchAccountEmail` (тесты, fallback-путь).
- Проверено: аккаунты показываются как `danila-763@yandex.ru` и
  `danila20031223@gmail.com`; routing=usage шлёт запросы в аккаунт с остатком.

Заодно исправлено: `loader.fetch` больше не переписывает chat-запрос (это ломало
stream — пустой ответ/404); он пропускает его как есть, а перехватывает только
`/images/generations`.

## Видео (реализовано и проверено) — поправка к прежнему выводу

Прежний вывод «видео через magpie недоступно» был неверным: полное сообщение
magpie перечисляет и «a provider's models its own model list marks `kind:
"video"`». Достаточно объявить модели с `modalities.output: ["video"]` и
перехватить три пути.

- `src/video.mjs`: `videoModels()` (`wan3.0-video`, `happyhorse-1.1-r2v`,
  `output: ["video"]`), `videoPath()` (create/get/content),
  `handleVideoFetch`:
  - `POST /v1/videos` → `POST /api/v1/services/aigc/video-generation/video-synthesis`
    (`X-DashScope-Async: enable`) → `id = "<model>::<task_id>"`, `status: queued`;
  - `GET /v1/videos/{id}` → `GET /api/v1/tasks/{task_id}` → status/progress/url
    (PENDING→queued, RUNNING→in_progress, SUCCEEDED→completed, FAILED→failed с
    причиной);
  - `GET /v1/videos/{id}/content` → скачивает `video_url` и стримит байты.
- `loader.fetch` проверяет видео-пути первыми.

Проверено вживую через magpie: `POST /v1/videos` → id, опрос → `completed` за
~4 мин, `/content` → `video/mp4` 8.4 МБ (оранжевый робот машет — по промпту).
60/60 тестов.

## Аудио: почему не покрыто (по докам Qwen Cloud)

Из `docs.qwencloud.com/developer-guides/speech/*.md`:

- `qwen-audio-3.0-tts-plus` и `-tts-flash` — **только WebSocket**; HTTP есть лишь у
  `qwen-audio-3.1-tts-plus/flash`, которых в Token Plan нет (`Model not exist`).
- `qwen-audio-3.0-asr-flash` — HTTP, но через `ap-southeast-1.maas.qwencloudapi.com`
  (`multimodal-generation` + `input_audio` + `X-DashScope-SSE: disable`); ключ
  Token Plan там отвергается (`401 InvalidApiKey`) — это другой тип ключа.
- `-realtime-plus` — WebSocket-сессия, маршрута в magpie нет.

Итог: аудио вне подписки Token Plan. Работало бы с обычным API-ключом
Qwen Cloud (не token plan), отдельной веткой плагина на `ap-southeast-1.maas`.

## Аудио (реализовано и проверено) — поправка к прежнему выводу

Прежний вывод «аудио вне Token Plan» был неверным: я звал не тем путём и полем.
На token-plan хосте всё работает:

- **ASR** `qwen-audio-3.0-asr-flash`: `POST /api/v1/services/aigc/multimodal-generation/generation`
  с `input.messages[].content[].input_audio.data` (URL **или** `data:audio/wav;base64,…`)
  и `X-DashScope-SSE: disable` → `sentence.text`. Проверено и с URL, и с base64.
- **TTS** `qwen-audio-3.0-tts-plus`:
  `POST /api/v1/services/audio/tts/SpeechSynthesizer` с `input {text, voice, format}`
  → `output.audio.url`. Голос обязателен: `longanlufeng` отвечает 200,
  `longanyuanfei`/`longanfengyue` дают `Engine error [411]`.
- **Realtime** `qwen-audio-3.0-realtime-plus` — WebSocket-сессия, маршрута в
  magpie нет; не покрыто.

Реализация: `src/audio.mjs` (`audioModels`, `audioPath`, `handleAudioFetch`),
`loader.fetch` перехватывает `/v1/audio/speech` и `/v1/audio/transcriptions`
раньше остального. В config модели объявлены с
`modalities.output: ["audio"]` (TTS, с `provider.npm/api`) и пустым output
(транскрипция) — поэтому они не попадают в chat-списки, но эндпоинты работают.

Проверено через magpie: `/v1/audio/speech` → `audio/x-wav` 88 КБ (RIFF WAVE,
24 кГц), `/v1/audio/transcriptions` (multipart) → `{"text":"Please send the
quarterly project report…"}`. 67/67 тестов.

## Правки по OCR (37 замечаний)

Исправлено:

- **high** `src/video.mjs`: `return create(...)` без `await` — ошибка сети уходила
  unhandled rejection мимо `try/catch`; теперь `await`, ответ 502.
- **high** `src/audio.mjs`: MIME брался из `content-type` (у multipart — неверный);
  теперь по сигнатуре байтов (RIFF/ID3/fLaC/OggS/ftyp), тело без сигнатуры — 400.
- **high (security)** `src/cdp.mjs`: email из ответа сервера шёл прямо в имя
  каталога; добавлен `safeAccountName` (path traversal невозможен).
- **medium** `src/video.mjs`: `content()` проверяет `res.ok`; `seconds`
  валидируется (NaN не уходит); `emailFromPage` получил таймаут 15 с.
- **medium** `index.mjs`: `handleAudioFetch/handleVideoFetch` получают URL, а не
  `Request` (иначе `String(input)` = `"[object Request]"`).
- Тесты: фикстура с настоящим email заменена синтетической.

Не исправлено (low, осознанно): вложенные тернарники, мёртвый код и устаревшие
заголовки в тестах, дрейф `created_at` при опросе, дублирование хелпера задачи,
хардкод хоста в трёх файлах.

## Второй проход по OCR (все оставшиеся замечания)

- Общий `src/base.mjs`: `HOST`, `MAAS`, `errorType`/`errorResponse`,
  `jsonResponse`, `isHttpUrl` — хост больше не дублируется в трёх файлах.
- `src/audio.mjs`: `sample_rate` берётся из WAV-заголовка (не хардкод),
  `format` — из сигнатуры; принимаются и другие формы ответа
  (`output.text`, `output.sentence.text`, `text`); адрес аудио проверяется на
  http(s); `body === null || body === undefined` вместо `== null`.
- `src/video.mjs`: общий `fetchTask` (без дублирования), `created_at` из
  `submit_time` задачи (не дрейфует), `content()` отдаёт тело потоком (не
  держит фильм в памяти), адрес файла проверяется на http(s), `modalities.input`
  соответствует модели (картинка только у image-driven), вложенные тернарники
  заменены ветками.
- `src/account.mjs`: мёртвый `fetchAccountEmail` удалён (email читает страница
  через CDP), остался `safeAccountName`.
- Тесты: добавлены ветки ошибок TTS/ASR (нет текста, нет аудио, не-http адрес,
  не-JSON ответ, GET на аудио-маршрут), поправлены устаревшие заголовки и
  мёртвый захват в `test/images.test.mjs`.

### Третий проход (rerun OCR по фиксам)

- `safeAccountName`: точечные имена (`.`, `..`, `...`) и пустое → `_`
  (path traversal закрыт).
- `audioBytes`: `ftyp` ищется на смещении 4 (box size), а тело без сигнатуры
  принимается, если content-type `audio/*` (редкий кодек не отвергается).
- `cdp.emailFromPage`: таймер очищается (`clearTimeout`).
- `video`: `seconds` в ответе — валидированный; `submit_time` трактуется как
  UTC; host берётся из `base.mjs` (включая `IMAGE_ENDPOINT`).

### Четвёртый проход (OCR на deepseek/deepseek-flash)

- high: mp4-ветка резала от `ftyp`, теряя size-слово бокса — теперь от начала
  бокса (`i - offset`), проверено сравнением байтов.
- Санитайзер имени аккаунта стал инъективным: имя, которое пришлось изменить
  (`a/b` vs `a:b`, `.`/`..`), получает короткий sha256-хвост, поэтому два разных
  аккаунта не делят каталог, а точечные имена не ходят по дереву; длина
  ограничена 120 символами.
- `content()` получил тот же guard на не-JSON задачу, что `read()`.
- `submit_time`: зона проверяется анкором (`$`), а не любым `z` в строке.
- Добавлены сигнатуры webm/amr; `provider.api` TTS берётся из `base.mjs`.

### Починка после падения плагина

Правка вводила `MIME_FORMAT[type] ?? type.split("/")[1] || "wav"` — JavaScript
запрещает смешивать `??` и `||` без скобок, модуль не парсился, и magpie отказал
во всей загрузке («didn't load: Unexpected ||»), поэтому все запросы отвечали
«nowhere to send its requests». Исправлено скобками; добавлен
`test/parse.test.mjs`, который импортирует каждый модуль — синтаксическая ошибка
теперь валит тесты сразу, а не только в рантайме magpie.
