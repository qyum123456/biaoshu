import fs from 'fs';
import path from 'node:path';
const p = path.join(process.env.USERPROFILE, 'openbidkit-bid-analysis-fix/stored-items/_summary.json');
const data = JSON.parse(fs.readFileSync(p, 'utf8'));
const items = Array.isArray(data) ? data : data.items || [];
for (const it of items) {
  const content = it.content;
  console.log(JSON.stringify({
    itemId: it.itemId,
    label: it.label,
    status: it.status,
    updatedAt: it.updatedAt,
    contentLen: typeof content === 'string' ? content.length : null,
  }));
}
