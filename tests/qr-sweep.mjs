import { qrMatrix, chooseVersion } from '../js/qr.js';
import { writeFileSync } from 'node:fs';
const cases = [];
// Для каждой версии 1..20 подбираем строку, которая ровно в неё попадает.
const caps = [];
for (let len = 1; len < 900; len++) {
  const v = chooseVersion(len);
  if (!caps[v]) caps[v] = len;
  if (v >= 20) break;
}
for (let v = 1; v <= 20; v++) {
  const len = caps[v];
  if (!len) continue;
  const text = Array.from({ length: len }, (_, i) => 'ABCdef0123-_'[i % 12]).join('');
  cases.push({ v, text, matrix: qrMatrix(text) });
}
writeFileSync('qr-sweep.json', JSON.stringify(cases));
console.log('сгенерировано версий:', cases.length);
