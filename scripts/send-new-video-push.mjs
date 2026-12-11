
import fs from 'node:fs';
import crypto from 'node:crypto';

// ============================================
// ANGEL SMART — PUSH NOTIFICATION ENGINE
// ============================================

const ledgerPath = 'push-notified-ids.json';

const endpoint =
  'https://cmiylzpmpwqbacjoqtkx.supabase.co/functions/v1/angel-smart-send-push';

const site =
  'https://angeluzunov.site/music-catalog.json';

const MAX_CHECKS = 24;
const CHECK_INTERVAL = 10000;
const SITE_TIMEOUT = 10000;
const PUSH_TIMEOUT = 120000;

const sleep = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

const validId = id =>
  typeof id === 'string' &&
  /^[\w-]{11}$/.test(id);

// ============================================
// 1. ПРОВЕРКА НА PUSH РЕГИСТЪРА
// ============================================

if (!fs.existsSync(ledgerPath)) {
  throw new Error('Липсва Push регистърът.');
}

const state = JSON.parse(
  fs.readFileSync(ledgerPath, 'utf8')
);

if (
  !state ||
  !Array.isArray(state.sent) ||
  !Array.isArray(state.pending) ||
  !state.sent.every(validId)
) {
  throw new Error('Невалиден Push регистър.');
}

const sentIds = new Set(state.sent);
const pendingIds = new Set();

for (const video of state.pending) {
  if (
    !video ||
    !validId(video.id) ||
    typeof video.title !== 'string' ||
    !video.title.trim()
  ) {
    throw new Error(
      'Невалиден видеоклип в Push регистъра.'
    );
  }

  if (pendingIds.has(video.id)) {
    throw new Error(
      'Дублиран pending запис: ' + video.id
    );
  }

  if (sentIds.has(video.id)) {
    throw new Error(
      'Видеоклип присъства в sent и pending: ' +
      video.id
    );
  }

  pendingIds.add(video.id);
}

state.version = 2;
state.sent = [...sentIds].sort();

// ============================================
// 2. БЕЗОПАСНО ЗАПИСВАНЕ НА РЕГИСТЪРА
// ============================================

let lastLedgerContent =
  fs.readFileSync(ledgerPath, 'utf8');

function saveLedger() {
  const currentContent =
    fs.readFileSync(ledgerPath, 'utf8');

  if (currentContent !== lastLedgerContent) {
    throw new Error(
      'Push регистърът е променен от друг процес.'
    );
  }

  const temporaryPath =
    ledgerPath +
    '.tmp-' +
    process.pid +
    '-' +
    crypto.randomUUID();

  const output =
    JSON.stringify(state, null, 2) + '\n';

  try {
    fs.writeFileSync(
      temporaryPath,
      output,
      {
        encoding: 'utf8',
        flag: 'wx'
      }
    );

    JSON.parse(
      fs.readFileSync(temporaryPath, 'utf8')
    );

    fs.renameSync(
      temporaryPath,
      ledgerPath
    );

    lastLedgerContent = output;

  } finally {
    if (fs.existsSync(temporaryPath)) {
      fs.unlinkSync(temporaryPath);
    }
  }
}

// ============================================
// 3. ПРОВЕРКА ЗА ЧАКАЩИ ИЗВЕСТИЯ
// ============================================

if (state.pending.length === 0) {
  console.log('Няма чакащи Push известия.');
  process.exit(0);
}

const secret = process.env.PUSH_ADMIN_SECRET;

if (!secret || !secret.trim()) {
  throw new Error(
    'Липсва GitHub secret PUSH_ADMIN_SECRET'
  );
}

const pending = [...state.pending];

console.log('====================================');
console.log('ANGEL SMART — PUSH ENGINE');
console.log('====================================');
console.log('Чакащи известия: ' + pending.length);
console.log('Обработени записи: ' + state.sent.length);

// ============================================
// 4. ПРОВЕРКА НА ПУБЛИЧНИЯ КАТАЛОГ
// ============================================

let availableIds = new Set();

for (let i = 0; i < MAX_CHECKS; i++) {
  try {
    console.log(
      'Проверка на сайта: ' +
      (i + 1) + '/' + MAX_CHECKS
    );

    const response = await fetch(
      site + '?pushcheck=' + Date.now(),
      {
        headers: {
          'Cache-Control': 'no-cache, no-store',
          'Pragma': 'no-cache'
        },
        signal: AbortSignal.timeout(SITE_TIMEOUT)
      }
    );

    if (response.ok) {
      const catalog = await response.json();

      if (!Array.isArray(catalog.songs)) {
        throw new Error(
          'Невалиден публичен каталог.'
        );
      }

      availableIds = new Set(
        catalog.songs
          .filter(v => v && validId(v.id))
          .map(v => v.id)
      );

      const availableCount = pending.filter(
        v => availableIds.has(v.id)
      ).length;

      console.log(
        'Достъпни нови клипове: ' +
        availableCount + '/' + pending.length
      );

      if (availableCount === pending.length) {
        break;
      }

    } else {
      console.log(
        'Сайтът върна HTTP ' + response.status
      );
    }

  } catch (error) {
    console.log(
      'Изчакване на сайта: ' + error.message
    );
  }

  if (i < MAX_CHECKS - 1) {
    await sleep(CHECK_INTERVAL);
  }
}

// ============================================
// 5. РАЗДЕЛЯНЕ НА ДОСТЪПНИТЕ КЛИПОВЕ
// ============================================

const ready = pending.filter(
  video => availableIds.has(video.id)
);

const unavailable = pending.filter(
  video => !availableIds.has(video.id)
);

for (const video of unavailable) {
  console.warn(
    'Клипът още не е достъпен: ' +
    video.id + ' — ' + video.title
  );
}

if (ready.length === 0) {
  throw new Error(
    'Новите клипове още не са достъпни. ' +
    'Всички известия остават pending.'
  );
}

// ============================================
// 6. ИЗПРАЩАНЕ НА PUSH ИЗВЕСТИЯ
// ============================================

let successful = 0;
let failures = 0;
let partial = 0;
let uncertain = 0;
let accepted = 0;
let expiredTotal = 0;

const validCount = value =>
  Number.isSafeInteger(value) && value >= 0;

for (const video of ready) {
  const cleanTitle = video.title
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);

  const title =
    '🎬 НОВО ВИДЕО | ANGEL SMART';

  const body =
    `„${cleanTitle}“ – нов видеоклип в ANGEL SMART! Отвори приложението и гледай.`
      .slice(0, 240);

  console.log('');
  console.log('Изпращане за: ' + video.id);
  console.log('Заглавие: ' + cleanTitle);

  let result;
  let response;

  try {
    response = await fetch(endpoint, {
      method: 'POST',

      headers: {
        Authorization: `Bearer ${secret}`,
        'Content-Type': 'application/json'
      },

      body: JSON.stringify({
        title,
        body,
        url: '/Smart-v1.html',
        notification_key: 'video:' + video.id
      }),

      signal: AbortSignal.timeout(PUSH_TIMEOUT)
    });

    result = await response.json();

  } catch (error) {
    uncertain++;

    console.error(
      'Непотвърден резултат за ' +
      video.id + ': ' + error.message
    );

    console.error(
      'Записът остава pending. ' +
      'Провери Supabase преди повторен опит.'
    );

    // Не продължаваме с нови заявки при
    // неопределен резултат от сървъра.
    break;
  }

  console.log('Push резултат:', {
    videoId: video.id,
    httpStatus: response.status,
    ok: result?.ok,
    total: result?.total,
    sent: result?.sent,
    failed: result?.failed,
    expired: result?.expired,
    error: result?.error
  });

  // ==========================================
  // 7. ПРОВЕРКА НА ОТГОВОРА ОТ SUPABASE
  // ==========================================

  if (
    !result ||
    !validCount(result.total) ||
    !validCount(result.sent) ||
    !validCount(result.failed) ||
    !validCount(result.expired) ||
    result.total !==
      result.sent +
      result.failed +
      result.expired
  ) {
    uncertain++;

    console.error(
      'Невалиден или непълен Push отчет. ' +
      'Не маркираме известието като изпратено.'
    );

    break;
  }

  accepted += result.sent;
  expiredTotal += result.expired;

  // Частично успешно изпращане.

  if (result.sent > 0 && result.failed > 0) {
    partial++;

    console.warn(
      'Частично успешно изпращане: ' +
      result.sent + ' приети, ' +
      result.failed + ' неуспешни.'
    );

    console.warn(
      'Не повтаряме заявката автоматично. ' +
      'Необходима е проверка в Supabase.'
    );

    break;
  }

  // Непотвърдено изпращане с приети известия.

  if (
    (!response.ok || result.ok !== true) &&
    result.sent > 0
  ) {
    uncertain++;

    console.error(
      'Има приети известия, но сървърът ' +
      'не потвърди операцията като успешна.'
    );

    break;
  }

  // Неуспешно изпращане.

  if (
    !response.ok ||
    result.ok !== true ||
    result.failed !== 0 ||
    result.sent === 0
  ) {
    failures++;

    console.error(
      'Push не е потвърден за ' + video.id
    );

    continue;
  }

  // ==========================================
  // 8. ПОТВЪРДЕНО УСПЕШНО ИЗПРАЩАНЕ
  // ==========================================

  state.sent = [
    ...new Set([
      ...state.sent,
      video.id
    ])
  ].sort();

  state.pending = state.pending.filter(
    v => v.id !== video.id
  );

  // Записваме веднага след потвърждение.
  // При грешка прекратяваме изпълнението.

  saveLedger();

  successful++;

  console.log(
    'Успешно обработено известие: ' +
    video.id
  );

  console.log(
    'Приети от Push доставчика: ' +
    result.sent
  );

  console.log(
    'Изтекли абонаменти: ' +
    result.expired
  );

  await sleep(1000);
}

// ============================================
// 9. ОКОНЧАТЕЛЕН ОТЧЕТ
// ============================================

console.log('');
console.log('====================================');
console.log('ANGEL SMART — PUSH ОТЧЕТ');
console.log('====================================');

console.log(
  'Успешно обработени клипове: ' +
  successful
);

console.log(
  'Неуспешни операции: ' + failures
);

console.log(
  'Частично успешни операции: ' + partial
);

console.log(
  'Непотвърдени операции: ' + uncertain
);

console.log(
  'Приети Push известия: ' + accepted
);

console.log(
  'Изтекли абонаменти: ' + expiredTotal
);

console.log(
  'Недостъпни видеоклипове: ' +
  unavailable.length
);

console.log(
  'Общо обработени записи: ' +
  state.sent.length
);

console.log(
  'Оставащи pending записи: ' +
  state.pending.length
);

console.log('====================================');

if (
  failures > 0 ||
  partial > 0 ||
  uncertain > 0 ||
  unavailable.length > 0 ||
  state.pending.length > 0
) {
  console.error(
    'Има необработени Push известия. ' +
    'Провери отчета преди повторно изпращане.'
  );

  process.exitCode = 1;

} else {
  console.log(
    'Всички чакащи Push известия са обработени.'
  );
}
