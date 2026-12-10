const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const calendarPath = path.join(__dirname, 'content_calendar.json');
const calendar = JSON.parse(fs.readFileSync(calendarPath, 'utf8'));

const pending = calendar.slots.filter((s) => {
  if (s.status !== 'pending') return false;
  const num = Number(String(s.id || '').replace('slot_', ''));
  return num >= 16;
});

console.log(`Total klip Gibran GTA VI siap upload langsung (Public): ${pending.length}`);

let uploaded = 0;
for (const slot of pending) {
  console.log(`\n=== [${slot.id}] Uploading Public: ${slot.title} ===`);
  const args = [
    path.join(__dirname, 'upload_youtube.js'),
    '--file', slot.file,
    '--title', slot.title,
    '--desc', slot.description || '',
    '--tags', slot.tags || '',
    '--category', String(slot.category || '20')
  ];

  try {
    const out = execFileSync('node', args, { cwd: __dirname, encoding: 'utf8' });
    console.log(out.replace(/Progress upload:[^\r\n]*\r?/g, '').trim());
    const idMatch = out.match(/Video ID\s*:\s*(\S+)/);
    const urlMatch = out.match(/URL\s*:\s*(\S+)/);
    slot.status = 'published';
    slot.videoId = idMatch ? idMatch[1] : null;
    slot.url = urlMatch ? urlMatch[1] : null;
    slot.publishAt = new Date().toISOString();
    fs.writeFileSync(calendarPath, JSON.stringify(calendar, null, 2), 'utf8');
    uploaded++;
  } catch (err) {
    const msg = `${err.stdout || ''}\n${err.stderr || ''}\n${err.message || ''}`;
    console.error(`[STOPPED] ${slot.id}:`, msg);
    break;
  }
}

console.log(`\nSELESAI! Total tayang langsung (Public): ${uploaded} / ${pending.length}`);
