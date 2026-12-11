
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const playlists = {
  folk: 'PLXwYMOQjhvHeRqABXJZj8NPC0pNSPsPLj',
  popfolk: 'PLXwYMOQjhvHdQd7Hqw3rQjjYSJ4v39KnW',
  estrada: 'PLXwYMOQjhvHd_EDw64dVnyfGzP37Q-dcO'
};

const root = process.cwd();
const catalogPath = path.join(root, 'music-catalog.json');
const out = path.join(root, 'preview');

const sha = x =>
  crypto.createHash('sha256').update(x).digest('hex');

const validId = id =>
  typeof id === 'string' && /^[\w-]{11}$/.test(id);

const key = process.env.YOUTUBE_API_KEY?.trim();

if (!key) {
  throw new Error('Липсва GitHub secret YOUTUBE_API_KEY.');
}

const oldText = fs.readFileSync(catalogPath);
const old = JSON.parse(oldText.toString('utf8'));

if (!Array.isArray(old.songs)) {
  throw new Error('Невалиден текущ каталог.');
}

const oldBy = new Map();

for (const song of old.songs) {
  if (
    !song ||
    !validId(song.id) ||
    typeof song.title !== 'string' ||
    !song.title.trim() ||
    typeof song.description !== 'string' ||
    ![...Object.keys(playlists), 'other'].includes(song.category)
  ) {
    throw new Error('Невалиден запис в текущия каталог.');
  }

  if (oldBy.has(song.id)) {
    throw new Error(
      'Дублиран ID в текущия каталог: ' + song.id
    );
  }

  oldBy.set(song.id, song);
}

const album = old.songs.filter(
  x => x.category === 'other'
);

if (album.length !== 1) {
  throw new Error(
    'Очаква се точно един непроменян албум.'
  );
}

const sleep = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

// YouTube API — timeout и повторни опити

async function getPage(url, category) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    let response, data;

    try {
      response = await fetch(url, {
        signal: AbortSignal.timeout(20000)
      });

      data = await response.json();

    } catch {
      if (attempt === 3) {
        throw new Error(
          'YouTube API: мрежова грешка или невалиден отговор за ' +
          category
        );
      }

      await sleep(attempt * 2000);
      continue;
    }

    if (response.ok) {
      if (!Array.isArray(data.items)) {
        throw new Error(
          'Невалиден отговор за ' + category
        );
      }

      return data;
    }

    if (
      (response.status === 429 || response.status >= 500) &&
      attempt < 3
    ) {
      await sleep(attempt * 2000);
      continue;
    }

    throw new Error(
      'YouTube API: HTTP ' +
      response.status +
      ' за ' +
      category
    );
  }
}

// Извличане на видеоклиповете

const candidates = new Map();

for (const [category, playlistId] of Object.entries(playlists)) {

  let pageToken = '';
  let pages = 0;

  const seen = new Set();
  const tokens = new Set();

  do {
    if (++pages > 100 || tokens.has(pageToken)) {
      throw new Error(
        'Невалидна пагинация за ' + category
      );
    }

    tokens.add(pageToken);

    const url = new URL(
      'https://www.googleapis.com/youtube/v3/playlistItems'
    );

    url.searchParams.set(
      'part',
      'snippet,contentDetails'
    );

    url.searchParams.set('playlistId', playlistId);
    url.searchParams.set('maxResults', '50');
    url.searchParams.set('key', key);

    if (pageToken) {
      url.searchParams.set('pageToken', pageToken);
    }

    const data = await getPage(url, category);

    for (const item of data.items) {

      const id =
        item.contentDetails?.videoId ||
        item.snippet?.resourceId?.videoId;

      const title = item.snippet?.title;

      if (
        !validId(id) ||
        typeof title !== 'string' ||
        !title.trim() ||
        ['Private video', 'Deleted video'].includes(title) ||
        seen.has(id)
      ) {
        continue;
      }

      seen.add(id);

      if (!candidates.has(id)) {
        candidates.set(id, []);
      }

      candidates.get(id).push({
        id,
        title,
        category
      });
    }

    pageToken = data.nextPageToken || '';

    if (typeof pageToken !== 'string') {
      throw new Error(
        'Невалиден pageToken за ' + category
      );
    }

  } while (pageToken);

  if (!seen.size) {
    throw new Error(
      'Празен плейлист: ' +
      category +
      '. Публикуването е блокирано.'
    );
  }
}

// Обработка на каталога

const next = [];
const duplicates = [];
const retained = [];

for (const [id, options] of candidates) {

  const prev = oldBy.get(id);

  // Албумът остава непроменен

  if (prev?.category === 'other') {
    duplicates.push({
      ...options[0],
      note: 'Запазен като албум'
    });

    continue;
  }

  // При дублиране се предпочита досегашната категория

  const chosen =
    options.find(
      x => x.category === prev?.category
    ) || options[0];

  if (options.length > 1) {
    duplicates.push({
      ...chosen,
      note:
        'Категории: ' +
        options.map(x => x.category).join(', ')
    });
  }

  // Запазване на описания, addedAt и останалите полета

  next.push({
    ...prev,
    ...chosen,
    description: prev?.description ?? ''
  });
}

// Защита срещу неволно изтриване

const found = new Set(
  next.map(x => x.id)
);

for (const song of old.songs) {
  if (
    song.category !== 'other' &&
    !found.has(song.id)
  ) {
    next.push(song);
    retained.push(song);
  }
}

// Проверка за празни категории

for (const category of Object.keys(playlists)) {
  if (!next.some(x => x.category === category)) {
    throw new Error(
      'Категорията остава празна: ' + category
    );
  }
}

// Нови видеоклипове

const added = next.filter(
  x => !oldBy.has(x.id)
);

// Преименувани видеоклипове

const renamed = next.filter(
  x =>
    oldBy.has(x.id) &&
    oldBy.get(x.id).title !== x.title
);

// Преместени видеоклипове

const moved = next
  .filter(
    x =>
      oldBy.has(x.id) &&
      oldBy.get(x.id).category !== x.category
  )
  .map(x => ({
    ...x,
    note:
      oldBy.get(x.id).category +
      ' → ' +
      x.category
  }));

// Предварителен каталог

const proposed = {
  ...old,
  songs: [...next, ...album]
};

const previewText =
  JSON.stringify(proposed, null, 2) + '\n';

// Генериране на отчет

const lines = [
  '# ANGEL SMART — отчет за ръчно одобрение',

  '',

  'Проверката НЕ публикува нищо. За публикуване стартирай „02 — Одобри и публикувай“.',

  '',

  `**Нови:** ${added.length} · **Премахнати:** 0 · **Преименувани:** ${renamed.length} · **Преместени:** ${moved.length} · **Запазени въпреки липса:** ${retained.length} · **Дублирания:** ${duplicates.length}`,

  '',

  ...[
    ['Нови клипове', added],
    ['Клипове за премахване', []],
    ['Променени заглавия', renamed],
    ['Преместени клипове', moved],
    ['Липсващи в плейлистите, но запазени', retained],
    ['Дублирания между плейлисти', duplicates]

  ].flatMap(([name, items]) => [

    '## ' + name,

    '',

    ...(items.length
      ? items.map(
          x =>
            '- [' +
            x.category +
            '] ' +
            x.title +
            (x.note ? ' (' + x.note + ')' : '') +
            ' — https://www.youtube.com/watch?v=' +
            x.id
        )
      : ['Няма']),

    ''
  ]),

  '## Албуми',

  '',

  'Запазен без промени: ' + album[0].title,

  ''
];

// Проверка за промени по време на синхронизацията

if (
  sha(fs.readFileSync(catalogPath)) !== sha(oldText)
) {
  throw new Error(
    'Каталогът е променен по време на проверката. Стартирай нова проверка.'
  );
}

// Записване на предварителните файлове

fs.mkdirSync(out, {
  recursive: true
});

fs.writeFileSync(
  path.join(out, 'music-catalog.json'),
  previewText
);

fs.writeFileSync(
  path.join(out, 'OTCHET.md'),
  lines.join('\n')
);

// SHA256 защита за ръчното одобрение

fs.writeFileSync(
  path.join(out, 'manifest.json'),

  JSON.stringify(
    {
      baseSha256: sha(oldText),
      previewSha256: sha(previewText)
    },
    null,
    2
  ) + '\n'
);

// Финален отчет

console.log(lines.join('\n'));
