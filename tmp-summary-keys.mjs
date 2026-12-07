import fs from 'fs';
import path from 'node:path';
const p = path.join(process.env.USERPROFILE, 'openbidkit-bid-analysis-fix/stored-items/_summary.json');
const data = JSON.parse(fs.readFileSync(p, 'utf8'));
const it = data[0];
console.log('type', Array.isArray(data), 'len', data.length);
console.log('keys', Object.keys(it));
console.log('sample', JSON.stringify(it).slice(0, 500));
