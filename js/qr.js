// Генератор QR-кода: байтовый режим, уровень коррекции L, версии 1–20.
//
// Нужен ровно для одного сценария — показать ключ доступа на старом телефоне и
// снять его камерой нового. Ради этого тащить библиотеку не хочется, а нужное
// подмножество стандарта укладывается в один файл. Уровень L выбран потому, что
// код читают с яркого экрана в упор: запас на повреждения не нужен, а места под
// данные он даёт максимум.

// Полное число кодовых слов и параметры блоков для уровня L, версии 1–20.
// [всего кодовых слов, слов коррекции на блок, число блоков]
const VERSIONS_L = [
  null,
  [26, 7, 1], [44, 10, 1], [70, 15, 1], [100, 20, 1], [134, 26, 1],
  [172, 18, 2], [196, 20, 2], [242, 24, 2], [292, 30, 2], [346, 18, 4],
  [404, 20, 4], [466, 24, 4], [532, 26, 4], [581, 30, 4], [655, 22, 6],
  [733, 24, 6], [815, 28, 6], [901, 30, 6], [991, 28, 7], [1085, 28, 8],
];

const ALIGN = {
  2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34],
  7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
  11: [6, 30, 54], 12: [6, 32, 58], 13: [6, 34, 62],
  14: [6, 26, 46, 66], 15: [6, 26, 48, 70], 16: [6, 26, 50, 74],
  17: [6, 30, 54, 78], 18: [6, 30, 56, 82], 19: [6, 30, 58, 86], 20: [6, 34, 62, 90],
};

const MASKS = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0,
];

// ——— арифметика GF(256), примитивный многочлен 0x11D ———

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

function rsGenerator(degree) {
  let poly = [1];
  for (let d = 0; d < degree; d++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let i = 0; i < poly.length; i++) {
      next[i] ^= gfMul(poly[i], EXP[d]);
      next[i + 1] ^= poly[i];
    }
    poly = next;
  }
  // Умножение накапливает коэффициенты по возрастанию степени, а деление ниже
  // ожидает их по убыванию — разворачиваем.
  return poly.reverse();
}

function rsEncode(data, ecLen) {
  const gen = rsGenerator(ecLen);
  const res = new Uint8Array(ecLen);
  for (const byte of data) {
    const factor = byte ^ res[0];
    res.copyWithin(0, 1);
    res[ecLen - 1] = 0;
    for (let i = 0; i < ecLen; i++) res[i] ^= gfMul(gen[i + 1], factor);
  }
  return res;
}

// ——— сборка потока данных ———

export function chooseVersion(byteLen) {
  for (let v = 1; v <= 20; v++) {
    const [total, ecPerBlock, blocks] = VERSIONS_L[v];
    const dataCw = total - ecPerBlock * blocks;
    const headerBits = 4 + (v < 10 ? 8 : 16);
    if (dataCw * 8 >= headerBits + byteLen * 8) return v;
  }
  throw new Error('Данные не помещаются в QR-код');
}

export function buildCodewords(bytes, version) {
  const [total, ecPerBlock, blocks] = VERSIONS_L[version];
  const dataCw = total - ecPerBlock * blocks;
  const bits = [];
  const push = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  push(0b0100, 4); // байтовый режим
  push(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) push(b, 8);

  const terminator = Math.min(4, dataCw * 8 - bits.length);
  push(0, terminator);
  while (bits.length % 8) bits.push(0);

  const data = new Uint8Array(dataCw);
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let k = 0; k < 8; k++) byte = (byte << 1) | bits[i + k];
    data[i / 8] = byte;
  }
  // Добор заполнителями 0xEC / 0x11 по стандарту.
  for (let i = bits.length / 8, alt = 0; i < dataCw; i++, alt++) {
    data[i] = alt % 2 === 0 ? 0xec : 0x11;
  }

  // Разбиение на блоки: остаток от деления даёт блоки на одно слово длиннее.
  const shortLen = Math.floor(dataCw / blocks);
  const longCount = dataCw % blocks;
  const dataBlocks = [];
  const ecBlocks = [];
  let pos = 0;
  for (let b = 0; b < blocks; b++) {
    const len = shortLen + (b >= blocks - longCount ? 1 : 0);
    const block = data.subarray(pos, pos + len);
    pos += len;
    dataBlocks.push(block);
    ecBlocks.push(rsEncode(block, ecPerBlock));
  }

  // Чередование: сначала данные по столбцам блоков, затем коррекция.
  const out = [];
  const maxData = shortLen + (longCount ? 1 : 0);
  for (let i = 0; i < maxData; i++) {
    for (const blk of dataBlocks) if (i < blk.length) out.push(blk[i]);
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const blk of ecBlocks) out.push(blk[i]);
  }
  return out;
}

// ——— матрица ———

function buildMatrix(codewords, version) {
  const size = version * 4 + 17;
  const m = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setF = (r, c, v) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    m[r][c] = v;
    reserved[r][c] = 1;
  };

  // Поисковые узоры и разделители.
  for (const [br, bc] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const inner = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const dark = inner && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setF(br + r, bc + c, dark ? 1 : 0);
      }
    }
  }

  // Синхрополосы.
  for (let i = 8; i < size - 8; i++) {
    setF(6, i, i % 2 === 0 ? 1 : 0);
    setF(i, 6, i % 2 === 0 ? 1 : 0);
  }

  // Выравнивающие узоры (кроме тех, что накрыли бы поисковые).
  const centers = ALIGN[version] || [];
  for (const r of centers) {
    for (const c of centers) {
      const nearFinder =
        (r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8);
      if (nearFinder) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setF(r + dr, c + dc, dark ? 1 : 0);
        }
      }
    }
  }

  // Тёмный модуль и резерв под сведения о формате.
  setF(size - 8, 8, 1);
  for (let i = 0; i < 9; i++) {
    if (m[8][i] === -1) setF(8, i, 0);
    if (m[i][8] === -1) setF(i, 8, 0);
  }
  for (let i = 0; i < 8; i++) {
    if (m[8][size - 1 - i] === -1) setF(8, size - 1 - i, 0);
    if (m[size - 1 - i][8] === -1) setF(size - 1 - i, 8, 0);
  }
  // Резерв под сведения о версии.
  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      const a = Math.floor(i / 3);
      const c = i % 3;
      setF(size - 11 + c, a, 0);
      setF(a, size - 11 + c, 0);
    }
  }

  // Укладка данных змейкой снизу вправо-вверх.
  const bits = [];
  for (const cw of codewords) for (let i = 7; i >= 0; i--) bits.push((cw >>> i) & 1);

  let idx = 0;
  let dir = -1;
  let row = size - 1;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col = 5; // шестой столбец занят синхрополосой
    for (;;) {
      for (let k = 0; k < 2; k++) {
        const c = col - k;
        if (!reserved[row][c]) {
          m[row][c] = idx < bits.length ? bits[idx++] : 0;
        }
      }
      row += dir;
      if (row < 0 || row >= size) {
        row -= dir;
        dir = -dir;
        break;
      }
    }
  }

  return { m, reserved, size };
}

function penalty(m, size) {
  let score = 0;

  const runScore = (get) => {
    for (let a = 0; a < size; a++) {
      let run = 1;
      for (let b = 1; b < size; b++) {
        if (get(a, b) === get(a, b - 1)) {
          run++;
        } else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
  };
  runScore((r, c) => m[r][c]);
  runScore((c, r) => m[r][c]);

  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = m[r][c];
      if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) score += 3;
    }
  }

  const PAT1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const PAT2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const matches = (arr, pat) => pat.every((p, i) => arr[i] === p);
  for (let a = 0; a < size; a++) {
    for (let b = 0; b <= size - 11; b++) {
      const rowSlice = [], colSlice = [];
      for (let k = 0; k < 11; k++) {
        rowSlice.push(m[a][b + k]);
        colSlice.push(m[b + k][a]);
      }
      if (matches(rowSlice, PAT1) || matches(rowSlice, PAT2)) score += 40;
      if (matches(colSlice, PAT1) || matches(colSlice, PAT2)) score += 40;
    }
  }

  let dark = 0;
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) dark += m[r][c];
  const percent = (dark * 100) / (size * size);
  score += 10 * Math.floor(Math.abs(percent - 50) / 5);

  return score;
}

function placeFormat(m, size, mask) {
  const data = (0b01 << 3) | mask; // 01 — уровень коррекции L
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = (((data << 10) | rem) ^ 0x5412) >>> 0;

  // Первая копия идёт вдоль столбца 8 сверху вниз и вдоль строки 8 справа налево,
  // вторая — зеркально в двух других углах. Порядок задан стандартом.
  for (let i = 0; i < 15; i++) {
    const b = (bits >>> i) & 1;
    if (i < 6) m[i][8] = b;
    else if (i === 6) m[7][8] = b;
    else if (i === 7) m[8][8] = b;
    else if (i === 8) m[8][7] = b;
    else m[8][14 - i] = b;

    if (i < 8) m[8][size - 1 - i] = b;
    else m[size - 15 + i][8] = b;
  }
}

function placeVersion(m, size, version) {
  if (version < 7) return;
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  const bits = ((version << 12) | rem) >>> 0;
  for (let i = 0; i < 18; i++) {
    const b = (bits >>> i) & 1;
    const a = Math.floor(i / 3);
    const c = i % 3;
    m[size - 11 + c][a] = b;
    m[a][size - 11 + c] = b;
  }
}

/**
 * Строит матрицу QR-кода. Возвращает массив строк из 0/1.
 */
export function qrMatrix(text) {
  const bytes = new TextEncoder().encode(text);
  const version = chooseVersion(bytes.length);
  const codewords = buildCodewords(bytes, version);
  const { m, reserved, size } = buildMatrix(codewords, version);

  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    const trial = m.map((row) => Int8Array.from(row));
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!reserved[r][c] && MASKS[mask](r, c)) trial[r][c] ^= 1;
      }
    }
    placeFormat(trial, size, mask);
    placeVersion(trial, size, version);
    const score = penalty(trial, size);
    if (!best || score < best.score) best = { score, matrix: trial };
  }

  return best.matrix.map((row) => Array.from(row));
}

/**
 * Отрисовывает QR-код как SVG-элемент. Всегда на белом фоне с тёмными модулями —
 * инверсия в тёмной теме ломает распознавание.
 */
export function qrSvg(text, quiet = 4) {
  const matrix = qrMatrix(text);
  const size = matrix.length;
  const dim = size + quiet * 2;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${dim} ${dim}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'QR-код с ключом доступа');

  const bg = document.createElementNS(svg.namespaceURI, 'rect');
  bg.setAttribute('width', String(dim));
  bg.setAttribute('height', String(dim));
  bg.setAttribute('fill', '#ffffff');
  svg.append(bg);

  let d = '';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (matrix[r][c]) d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
    }
  }
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', '#000000');
  svg.append(path);
  return svg;
}
