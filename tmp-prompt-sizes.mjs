import fs from 'fs';
import path from 'node:path';
import { execSync } from 'child_process';

const summary = JSON.parse(fs.readFileSync(path.join(process.env.USERPROFILE, 'openbidkit-bid-analysis-fix/stored-items/_summary.json'), 'utf8'));
console.log('MORNING_LENS', summary.map((it) => ({ id: it.itemId, len: it.len, status: it.status })));

// prompt sizes: HEAD vs working tree for bidAnalysis.ts functions
function extract(src, startRe, endRe) {
  const i = src.search(startRe);
  if (i < 0) return '';
  const rest = src.slice(i);
  const j = rest.search(endRe);
  return j < 0 ? rest : rest.slice(0, j);
}

const head = execSync('git show HEAD:server/src/tasks/utils/bidAnalysis.ts', { encoding: 'utf8' });
const cur = fs.readFileSync('server/src/tasks/utils/bidAnalysis.ts', 'utf8');

function sizes(label, src) {
  const sys = extract(src, /export const stableSystemPrompt = `/, /`;/);
  const jsonTaskFn = extract(src, /function jsonTask\(/, /\nexport const bidAnalysisTasks/);
  // fixedBid prompt is inside bidAnalysisTasks array - grab the block after id: 'fixedBidDocumentFormat'
  const fbStart = src.indexOf("id: 'fixedBidDocumentFormat'");
  const fb = fbStart >= 0 ? src.slice(fbStart, fbStart + 6000) : '';
  const fbPromptStart = fb.indexOf('prompt: () =>');
  let fbPrompt = '';
  if (fbPromptStart >= 0) {
    const tick = fb.indexOf('`', fbPromptStart);
    const tick2 = fb.indexOf('`', tick + 1);
    if (tick >= 0 && tick2 > tick) fbPrompt = fb.slice(tick, tick2 + 1);
  }
  return {
    label,
    fileChars: src.length,
    systemPromptChars: sys.length,
    jsonTaskHelperChars: jsonTaskFn.length,
    fixedBidPromptChars: fbPrompt.length,
  };
}
console.log('PROMPT_SIZES', JSON.stringify({ head: sizes('head', head), current: sizes('current', cur) }, null, 2));
console.log('SYSTEM_DELTA', sizes('current', cur).systemPromptChars - sizes('head', head).systemPromptChars);
console.log('FIXEDBID_PROMPT_DELTA', sizes('current', cur).fixedBidPromptChars - sizes('head', head).fixedBidPromptChars);
console.log('JSONTASK_DELTA', sizes('current', cur).jsonTaskHelperChars - sizes('head', head).jsonTaskHelperChars);
