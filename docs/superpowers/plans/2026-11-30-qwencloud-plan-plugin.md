# Qwen Cloud Token Plan Plugin — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Плагин magpie, который браузерным входом (CDP) забирает сессию международной консоли qwencloud.com и показывает окно расхода Token Plan (Month/Week) рядом с другими подписками.

**Architecture:** OpenCode-provider-plugin (как kiro), грузится `magpie plugin add ./path`. Объявляет `auth.provider="qwencloud-token-plan"`, метод входа `authorize=cdpSignIn` (спавнит Chromium/Vivaldi с выделенным постоянным профилем, читает cookie через CDP), `auth.usage` POST-ит международный шлюз и отдаёт окна. Модели провайдера не трогает (их served пресетный API-ключ).

**Tech Stack:** Bun/JS (ESM), `node:child_process`, `node:http`, CDP over WebSocket (нативный Bun WebSocket), `bun:test`. Без новых зависимостей.

**Spec:** `docs/superpowers/specs/2026-11-30-qwencloud-plan-plugin-design.md`

## Global Constraints

- Провайдер id: `qwencloud-token-plan`; регион `ap-southeast-1`; хост шлюза `ap-southeast-1-cs-data.qwencloud.com`; консоль `home.qwencloud.com`.
- Usage-ответ: `data.DataV2.data.data.per1MonthPercentage` (доля 0–1) + `per1MonthResetTime` (ms); недельный — `per1WeekPercentage`/`per1WeekResetTime`. Окно `used = p*100`, `resetsAt = ISO(ms)`.
- Вход только через браузер пользователя (CDP); НЕ автоматизировать SSO/капчу; НЕ трогать основной профиль; НЕ читать API-ключ провайдера.
- Cookie HttpOnly → читать через CDP `Storage.getCookies`, не `document.cookie`.
- `sec_token` из `window.ALIYUN_CONSOLE_CONFIG.SEC_TOKEN`; обновление `GET https://home.qwencloud.com/tool/user/info.json` → `data.secToken`.
- Детект авторизации: `ALIYUN_CONSOLE_CONFIG.CURRENT_PK` непустой и `SEC_TOKEN != "0"`.
- Браузер: `chromium`/`vivaldi`/`google-chrome` по PATH (есть `/usr/bin/chromium`, `/usr/bin/vivaldi`).
- Репозиторий плагина: `~/projects/magpie-qwencloud`. Тесты `bun test`.

## Review Focus

- Протухшая cookie → usage должен вернуть `signIn:"expired"` (не молча пустое окно), чтобы magpie алертил и предложил повторный вход.
- Протухший `sec_token` (cookie жива) → обновить через `/tool/user/info.json` и повторить, а не помечать вход истёкшим.
- Недельный план (`per1WeekPercentage`) → окно `Week`, не `Month`; отсутствие обоих полей → понятная ошибка, не NaN.
- Пользователь закрыл окно браузера / не вошёл за таймаут → cdpSignIn завершается отменой, не зависает и не оставляет порт/процесс.
- Плагин не должен ломать served моделей пресетным ключом (config merge сохраняет `...was`).

---

### Task 1: Scaffold + привязка к провайдеру (spike)

**Files:**
- Create: `~/projects/magpie-qwencloud/package.json`, `opencode.mjs`, `index.mjs`
- Test: ручная проверка через `magpie plugin` (smoke)

**Interfaces:**
- Produces: `QwenCloudPlugin({client, magpie})` → объект плагина с `auth.provider`, `config`; id провайдера `qwencloud-token-plan`.

- [ ] **Step 1: Создать репозиторий и package.json**

`git init ~/projects/magpie-qwencloud`. `package.json`: `{name:"magpie-qwencloud", type:"module", main:"./opencode.mjs", exports:{".":"./opencode.mjs"}}`. `opencode.mjs`: `export { QwenCloudPlugin } from "./index.mjs"`.

- [ ] **Step 2: Минимальный плагин (проверка привязки)**

`index.mjs`: `export async function QwenCloudPlugin({client, magpie}={}) { return { auth:{ provider:"qwencloud-token-plan", methods:[{type:"oauth", label:"Qwen Cloud console (browser)", authorize: async()=>({type:"oauth", cookie:"test"})}], async usage(){ return {error:"not implemented", signIn:"kept"} } }, async config(config){ config.provider??={}; const was=config.provider["qwencloud-token-plan"]??{}; config.provider["qwencloud-token-plan"]={...was}; } } }`.

- [ ] **Step 3: Загрузить и проверить привязку**

Run: `magpie plugin add ~/projects/magpie-qwencloud && magpie plugin list && magpie provider qwencloud-token-plan`
Expected: плагин on; провайдер цел (16 моделей, key, chat/anthropic URL не изменились); метод входа виден. Если same-id конфликтует (модели/ключ сломались) — FALLBACK: сменить id на `qwencloud-plan`, `config.provider["qwencloud-plan"]={name:"Qwen Cloud Plan", models:{}}`, окна отдельной карточкой; зафиксировать выбранный id во всех следующих задачах.

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "feat: scaffold plugin, verify provider attach"
```

---

### Task 2: Usage-модуль (TDD)

**Files:**
- Create: `src/usage.mjs`, `test/usage.test.mjs`

**Interfaces:**
- Consumes: id провайдера/регион/хост из Global Constraints.
- Produces:
  - `fetchUsage({cookie, secToken, region}, fetchImpl=fetch) → {period:"month"|"week", usedFraction:number, resetTime:number}`; бросает `Object.assign(Error,{gone:true})` при `NotLogined`.
  - `refreshSecToken(cookie, fetchImpl=fetch) → string`.
  - `usageWindows({cookie, secToken, region, account}, fetchImpl=fetch) → {user, plan:"Token Plan", windows:[{name, used, resetsAt}], signIn:"renewed"|"expired"|"kept", error?}`.

- [ ] **Step 1: Падающие тесты fetchUsage/refreshSecToken**

`test/usage.test.mjs` (bun:test): mock `fetchImpl` возвращает HAR-ответ `per1MonthPercentage:0.9400232827574645, per1MonthResetTime:1797523200000` → `fetchUsage` даёт `{period:"month", usedFraction:0.9400232827574645, resetTime:1797523200000}`; вариант `per1WeekPercentage` → `period:"week"`; ответ `errorCode:"BailianGateway.Login.NotLogined"` → бросает с `gone:true`; ответ без `per1MonthPercentage`/`per1WeekPercentage` → бросает понятную ошибку (не NaN); mock проверяет что POST body содержит `sec_token=`, `region=ap-southeast-1`, `params=` с `Api:"zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage"`. `refreshSecToken`: mock `{data:{secToken:"tok"}}` → `"tok"`.

- [ ] **Step 2: Запустить — фейл**

Run: `bun test test/usage.test.mjs`
Expected: FAIL (функции не определены).

- [ ] **Step 3: Реализовать fetchUsage + refreshSecToken**

`src/usage.mjs`: POST на шлюз (URL из Constraints) с заголовком `Cookie`, form-body `product=sfm_bailian&action=IntlBroadScopeAspnGateway&sec_token=<…>&region=<…>&params=<JSON {Api,Data:{cornerstoneParam:{domain,consoleSite:"QWENCLOUD",console:"ONE_CONSOLE",xsp_lang:"en-US",protocol:"V2",productCode:"p_efm"}},V:"1.0"}>` (точно как `qwen-usage.sh`). Разобрать `data.DataV2.data.data`; `NotLogined` → throw gone. `refreshSecToken`: GET `/tool/user/info.json` с Cookie → `data.secToken`.

- [ ] **Step 4: Запустить — пасс**

Run: `bun test test/usage.test.mjs`
Expected: PASS.

- [ ] **Step 5: Падающий тест usageWindows + реализация**

Тест: mock fetchUsage-ответ → `usageWindows` даёт `windows:[{name:"Month", used:94.00232827574645, resetsAt:new Date(1797523200000).toISOString()}]`, `signIn:"renewed"`; gone → `signIn:"expired"`; нет cookie → `signIn:"kept"`, error. Реализовать `usageWindows`: зовёт fetchUsage; при ошибке sec_token (не gone) → refreshSecToken + повтор; маппинг окна. Run `bun test` → PASS.

- [ ] **Step 6: Commit**

```bash
git add src/usage.mjs test/usage.test.mjs && git commit -m "feat: usage fetch + windows mapping"
```

---

### Task 3: CDP-вход (TDD чистых хелперов + ручная проверка потока)

**Files:**
- Create: `src/cdp.mjs`, `test/cdp.test.mjs`

**Interfaces:**
- Produces:
  - `findBrowser() → string|null` (первый найденный chromium/vivaldi/google-chrome).
  - `cookieHeader(cookies, domain) → string` (фильтр по домену, `name=value; …`).
  - `isAuthed(config) → boolean` (`CURRENT_PK` непустой && `SEC_TOKEN` не `"0"`/пусто).
  - `cdpSignIn({storageDir, timeoutMs=300000, spawnImpl, fetchImpl}) → {cookie, secToken, account, region}`.

- [ ] **Step 1: Падающие тесты хелперов**

`test/cdp.test.mjs`: `cookieHeader([{name:"a",value:"1",domain:".qwencloud.com"},{name:"b",value:"2",domain:".other.com"}], "home.qwencloud.com")` → `"a=1"`; пустой список → `""`. `isAuthed({CURRENT_PK:"123",SEC_TOKEN:"tok"})` → true; `{CURRENT_PK:"",SEC_TOKEN:"0"}` → false; `{}` → false. `findBrowser` возвращает строку или null.

- [ ] **Step 2: Запустить — фейл**

Run: `bun test test/cdp.test.mjs` → FAIL.

- [ ] **Step 3: Реализовать хелперы**

`src/cdp.mjs`: `findBrowser` (which по PATH), `cookieHeader` (фильтр domain.endsWith суффикса, join), `isAuthed`. Run `bun test test/cdp.test.mjs` → PASS.

- [ ] **Step 4: Реализовать cdpSignIn**

Спавн браузера `--user-data-dir=<storageDir>/browser-profile --remote-debugging-port=<свободный> --no-first-run --no-default-browser-check --new-window <console URL>`. Поллить `http://127.0.0.1:<port>/json/version` → WS URL; CDP `Runtime.evaluate` `window.ALIYUN_CONSOLE_CONFIG` до `isAuthed` (таймаут → отмена, kill процесса); `Storage.getCookies` → `cookieHeader`; `secToken/account` из конфига. Kill браузера, вернуть кред. Свободный порт — `node:http` listen(0).

- [ ] **Step 5: Ручная проверка потока**

Run: временный скрипт `bun -e 'import {cdpSignIn} from "./src/cdp.mjs"; console.log(await cdpSignIn({storageDir:"/tmp/qw-profile"}))'` → открывается браузер, после входа печатает cookie/secToken/account. Expected: cookie непустой, secToken не "0".

- [ ] **Step 6: Commit**

```bash
git add src/cdp.mjs test/cdp.test.mjs && git commit -m "feat: CDP browser sign-in"
```

---

### Task 4: Интеграция плагина + end-to-end

**Files:**
- Modify: `index.mjs`
- Test: `test/plugin.test.mjs` + ручная end-to-end проверка

**Interfaces:**
- Consumes: `usageWindows`, `refreshSecToken` (Task 2), `cdpSignIn` (Task 3).
- Produces: полный `QwenCloudPlugin` с `auth.methods[].authorize=cdpSignIn`, `auth.usage`, `auth.refresh`, хранением креда через `client.auth.set`.

- [ ] **Step 1: Падающий тест auth.usage**

`test/plugin.test.mjs`: вызвать `QwenCloudPlugin({client:{auth:{set:async()=>{},get:async()=>({type:"oauth",cookie:"c",secToken:"s",region:"ap-southeast-1",account:"a"})}}, magpie:{}})`, мок fetch через инъекцию → `auth.usage(getAuth)` возвращает `windows:[{name:"Month",used:94.00232827574645,…}]`, `signIn:"renewed"`. (fetchImpl пробросить через параметр плагина или модульный мок.)

- [ ] **Step 2: Запустить — фейл**

Run: `bun test test/plugin.test.mjs` → FAIL.

- [ ] **Step 3: Собрать плагин**

`index.mjs`: `auth.methods=[{type:"oauth",label:"Qwen Cloud console (browser)",authorize:(inputs)=>cdpSignIn({storageDir:magpie?.storageDir??…})}]`; `auth.usage(getAuth)` → usageWindows(кред); `auth.refresh` → refreshSecToken; `authorize` результат сохранять через `client.auth.set({path:{id},body:{type:"oauth",cookie,secToken,region,account,expires:0}})`; `config` merge `...was` (без loader). Run `bun test` → PASS.

- [ ] **Step 4: End-to-end вручную**

Run: `magpie plugin add ~/projects/magpie-qwencloud` (перезагрузить), `magpie plugin login qwencloud-token-plan` → браузер → вход → `magpie accounts` / `quotas.json` показывают окно Month. Expected: `used` ≈ `per1MonthPercentage*100` из консоли; модели провайдера по-прежнему served ключом.

- [ ] **Step 5: Переавторизация + протухание**

Повторный `magpie plugin login` → окно открывается залогиненным, cookie обновляется. Симулировать протухшую cookie (подменить кред) → usage `signIn:"expired"`, алерт. Очистить тестовый кред.

- [ ] **Step 6: Commit**

```bash
git add index.mjs test/plugin.test.mjs && git commit -m "feat: wire plugin auth + usage end-to-end"
```