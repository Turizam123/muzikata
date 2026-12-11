
import fs from 'node:fs';
import crypto from 'node:crypto';

// ============================================
// ANGEL SMART — APPROVED CATALOG PUBLISHER
// ============================================

const catalogPath = 'music-catalog.json';
const candidatePath = 'preview/music-catalog.json';
const manifestPath = 'preview/manifest.json';
const ledgerPath = 'push-notified-ids.json';

const categories = [
  'folk',
  'popfolk',
  'estrada',
  'other'
];

const validId = id =>
  typeof id === 'string' &&
  /^[\w-]{11}$/.test(id);

const sha = x =>
  crypto.createHash('sha256').update(x).digest('hex');

const readJSON = path => {
  try {
    return JSON.parse(fs.readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(
      'Невалиден или недостъпен JSON файл: ' +
      path + ' — ' + error.message
    );
  }
};

// ============================================
// 1. ПРОВЕРКА НА НЕОБХОДИМИТЕ ФАЙЛОВЕ
// ============================================

for (const path of [
  catalogPath,
  candidatePath,
  manifestPath
]) {
  if (!fs.existsSync(path)) {
    throw new Error('Липсва необходим файл: ' + path);
  }
}

// ============================================
// 2. ЗАРЕЖДАНЕ НА ОДОБРЕНИЯ КАТАЛОГ
// ============================================

const manifest = readJSON(manifestPath);

const current = fs.readFileSync(
  catalogPath, 'utf8'
);

const candidate = fs.readFileSync(
  candidatePath, 'utf8'
);

if (
  !manifest ||
  typeof manifest.baseSha256 !== 'string' ||
  typeof manifest.previewSha256 !== 'string' ||
  !/^[a-f0-9]{64}$/i.test(manifest.baseSha256) ||
  !/^[a-f0-9]{64}$/i.test(manifest.previewSha256)
) {
  throw new Error('Невалиден manifest.json');
}

// ============================================
// 3. ЗАЩИТА СРЕЩУ ОСТАРЯЛ КАТАЛОГ
// ============================================

if (sha(current) !== manifest.baseSha256) {
  throw new Error(
    'Каталогът е променен след предварителния ' +
    'преглед. Направи нова проверка.'
  );
}

if (sha(candidate) !== manifest.previewSha256) {
  throw new Error(
    'Предложеният каталог е променен.'
  );
}

const old = JSON.parse(current);
const next = JSON.parse(candidate);

// ============================================
// 4. ПРОВЕРКА НА ВАЛИДНОСТТА НА ПЕСНИТЕ
// ============================================

const valid = x =>
  x &&
  validId(x.id) &&
  typeof x.title === 'string' &&
  x.title.trim().length > 0 &&
  typeof x.description === 'string' &&
  categories.includes(x.category);

if (
  !old ||
  !Array.isArray(old.songs) ||
  !old.songs.length ||
  !old.songs.every(valid)
) {
  throw new Error('Невалиден текущ каталог');
}

if (
  !next ||
  !Array.isArray(next.songs) ||
  !next.songs.length ||
  !next.songs.every(valid)
) {
  throw new Error('Невалиден предложен каталог');
}

// ============================================
// 5. ЗАЩИТА СРЕЩУ ДУБЛИРАНИ ВИДЕОКЛИПОВЕ
// ============================================

const oldIds = old.songs.map(x => x.id);
const nextIds = next.songs.map(x => x.id);

if (new Set(oldIds).size !== oldIds.length) {
  throw new Error(
    'Дублирани видеоклипове в текущия каталог'
  );
}

if (new Set(nextIds).size !== nextIds.length) {
  throw new Error(
    'Дублирани видеоклипове в предложения каталог'
  );
}

// ============================================
// 6. ЗАЩИТА СРЕЩУ ИЗТРИВАНЕ НА СТАРИ ПЕСНИ
// ============================================

const nextIdSet = new Set(nextIds);

const missingSongs = old.songs.filter(
  song => !nextIdSet.has(song.id)
);

if (missingSongs.length > 0) {
  console.error(
    'Открити липсващи съществуващи песни:'
  );

  for (const song of missingSongs) {
    console.error(
      song.id + ' — ' + song.title
    );
  }

  throw new Error(
    'Публикуването е прекратено. ' +
    'Предложеният каталог премахва ' +
    missingSongs.length +
    ' съществуващи песни.'
  );
}

if (next.songs.length < old.songs.length) {
  throw new Error(
    'Новият каталог съдържа по-малко песни.'
  );
}

// ============================================
// 7. ЗАПАЗВАНЕ НА АЛБУМА БЕЗ ПРОМЕНИ
// ============================================

const originalAlbum = old.songs.filter(
  x => x.category === 'other'
);

const nextAlbum = next.songs.filter(
  x => x.category === 'other'
);

if (
  originalAlbum.length !== 1 ||
  JSON.stringify(originalAlbum) !==
  JSON.stringify(nextAlbum)
) {
  throw new Error(
    'Албумът не трябва да се променя'
  );
}

// ============================================
// 8. ПРОВЕРКА НА МУЗИКАЛНИТЕ КАТЕГОРИИ
// ============================================

for (const cat of [
  'folk',
  'popfolk',
  'estrada'
]) {
  if (!next.songs.some(x => x.category === cat)) {
    throw new Error('Празна категория: ' + cat);
  }
}

// ============================================
// 9. ИНДЕКС НА ПУБЛИКУВАНИТЕ ПЕСНИ
// ============================================

const previousSongs = new Map(
  old.songs.map(song => [song.id, song])
);

const publishedAt = new Date().toISOString();

let newCount = 0;
let preservedCount = 0;

const newSongs = [];

// ============================================
// 10. УПРАВЛЕНИЕ НА ДАТИТЕ
// ============================================

next.songs = next.songs.map(song => {
  const previous = previousSongs.get(song.id);

  if (previous) {
    preservedCount++;

    if (
      typeof previous.addedAt === 'string' &&
      !Number.isNaN(Date.parse(previous.addedAt))
    ) {
      return {
        ...song,
        addedAt: previous.addedAt
      };
    }

    // Стара песен без дата не става премиера.
    const { addedAt, ...rest } = song;

    return rest;
  }

  newCount++;

  newSongs.push({
    id: song.id,
    title: song.title,
    category: song.category
  });

  return {
    ...song,
    addedAt: publishedAt
  };
});

// ============================================
// 11. ЗАРЕЖДАНЕ НА PUSH РЕГИСТЪРА
// ============================================

const ledgerExists = fs.existsSync(ledgerPath);

const originalLedger = ledgerExists
  ? fs.readFileSync(ledgerPath, 'utf8')
  : null;

const ledger = ledgerExists
  ? JSON.parse(originalLedger)
  : {
      version: 2,
      sent: [],
      pending: []
    };

if (!ledger || typeof ledger !== 'object') {
  throw new Error('Невалиден Push регистър');
}

// Миграция на стария формат.

if (
  Array.isArray(ledger.ids) &&
  !ledger.sent &&
  !ledger.pending
) {
  ledger.sent = ledger.ids;
  ledger.pending = [];
  delete ledger.ids;
}

if (
  !Array.isArray(ledger.sent) ||
  !Array.isArray(ledger.pending) ||
  !ledger.sent.every(validId) ||
  !ledger.pending.every(
    v =>
      v &&
      validId(v.id) &&
      typeof v.title === 'string' &&
      v.title.trim().length > 0
  )
) {
  throw new Error(
    'Невалиден регистър push-notified-ids.json'
  );
}

// ============================================
// 12. ЗАЩИТА НА PUSH РЕГИСТЪРА
// ============================================

const sent = new Set(ledger.sent);
const pending = new Map();

for (const item of ledger.pending) {
  if (sent.has(item.id)) {
    throw new Error(
      'Push запис присъства едновременно в ' +
      'sent и pending: ' + item.id
    );
  }

  if (pending.has(item.id)) {
    throw new Error(
      'Дублиран pending Push запис: ' + item.id
    );
  }

  pending.set(item.id, item);
}

// Старите песни са базова линия.
// Не изпращаме повторно известия за тях.

for (const song of old.songs) {
  if (!pending.has(song.id)) {
    sent.add(song.id);
  }
}

// Добавяме само действително новите песни.

for (const song of next.songs) {
  if (
    !previousSongs.has(song.id) &&
    !sent.has(song.id) &&
    !pending.has(song.id)
  ) {
    pending.set(song.id, {
      id: song.id,
      title: song.title
    });
  }
}

const state = {
  version: 2,
  sent: [...sent].sort(),
  pending: [...pending.values()]
};

// ============================================
// 13. ПОДГОТОВКА НА ОКОНЧАТЕЛНИТЕ ФАЙЛОВЕ
// ============================================

const catalogOutput =
  JSON.stringify(next, null, 2) + '\n';

const ledgerOutput =
  JSON.stringify(state, null, 2) + '\n';

// ============================================
// 14. ПОСЛЕДНА ПРОВЕРКА ПРЕДИ ЗАПИС
// ============================================

if (
  sha(fs.readFileSync(catalogPath, 'utf8')) !==
  manifest.baseSha256
) {
  throw new Error(
    'Каталогът е променен по време на обработката.'
  );
}

if (
  sha(fs.readFileSync(candidatePath, 'utf8')) !==
  manifest.previewSha256
) {
  throw new Error(
    'Предварителният каталог е променен ' +
    'по време на обработката.'
  );
}

const latestLedger = fs.existsSync(ledgerPath)
  ? fs.readFileSync(ledgerPath, 'utf8')
  : null;

if (latestLedger !== originalLedger) {
  throw new Error(
    'Push регистърът е променен по време ' +
    'на обработката.'
  );
}

// ============================================
// 15. ЗАПИСВАНЕ НА ОКОНЧАТЕЛНИТЕ ФАЙЛОВЕ
// ============================================

const suffix =
  '.tmp-' + process.pid + '-' + crypto.randomUUID();

const tempCatalog = catalogPath + suffix;
const tempLedger = ledgerPath + suffix;

try {
  fs.writeFileSync(
    tempCatalog,
    catalogOutput,
    { encoding: 'utf8', flag: 'wx' }
  );

  fs.writeFileSync(
    tempLedger,
    ledgerOutput,
    { encoding: 'utf8', flag: 'wx' }
  );

  // Проверка на подготвените JSON файлове.
  readJSON(tempCatalog);
  readJSON(tempLedger);

  fs.renameSync(tempCatalog, catalogPath);
  fs.renameSync(tempLedger, ledgerPath);

} catch (error) {
  throw new Error(
    'Грешка при записването на каталога: ' +
    error.message
  );

} finally {
  for (const path of [tempCatalog, tempLedger]) {
    if (fs.existsSync(path)) {
      fs.unlinkSync(path);
    }
  }
}

// ============================================
// 16. ОКОНЧАТЕЛНА ДИАГНОСТИКА
// ============================================

console.log('');
console.log('====================================');
console.log('ANGEL SMART — ОДОБРЕН КАТАЛОГ');
console.log('====================================');

console.log(
  'Предишен брой песни: ' + old.songs.length
);

console.log(
  'Актуален брой песни: ' + next.songs.length
);

console.log('Нови песни: ' + newCount);
console.log('Запазени песни: ' + preservedCount);
console.log('Премахнати песни: 0');
console.log('Дублирани песни: 0');

console.log(
  'Обработени Push записи: ' + state.sent.length
);

console.log(
  'Чакащи Push известия: ' + state.pending.length
);

console.log('');
console.log('МУЗИКАЛНИ КАТЕГОРИИ:');

for (const cat of categories) {
  const count = next.songs.filter(
    song => song.category === cat
  ).length;

  console.log(cat + ': ' + count);
}

if (newSongs.length > 0) {
  console.log('');
  console.log('НОВИ ВИДЕОКЛИПОВЕ:');

  for (const song of newSongs) {
    console.log(
      song.category + ' | ' +
      song.id + ' | ' +
      song.title
    );
  }
}

console.log('');
console.log(
  'Дата на публикуване: ' + publishedAt
);

console.log(
  'SHA-256 на новия каталог: ' + sha(catalogOutput)
);

console.log('Всички проверки са успешни.');
console.log('Каталогът е готов за git commit.');
console.log('====================================');
