const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const calendarPath = path.join(__dirname, 'content_calendar.json');
const calendar = JSON.parse(fs.readFileSync(calendarPath, 'utf8'));

function saveCalendar(data) {
  const tmp = `${calendarPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, calendarPath);
}

for (const slot of calendar.slots) {
  if (slot.status === 'scheduled' || slot.status === 'published') {
    console.log(`[SKIP] ${slot.id} sudah ter-upload (${slot.url})`);
    continue;
  }

  const args = [path.join(__dirname, 'upload_youtube.js')];
  if (slot.type === 'vizard_clip') {
    args.push('--project', String(slot.projectId), '--clip', String(slot.clip));
  } else {
    args.push('--file', slot.file);
  }
  if (slot.title) args.push('--title', slot.title);
  if (slot.description) args.push('--desc', slot.description);
  if (slot.tags) args.push('--tags', slot.tags);
  if (slot.category) args.push('--category', String(slot.category));
  if (slot.publishAt) args.push('--publish-at', slot.publishAt);

  console.log(`\n=== [${slot.id}] Scheduling for ${slot.publishAt} ===`);
  try {
    const out = execFileSync('node', args, {
      cwd: __dirname,
      encoding: 'utf8'
    });
    console.log(out);
    const idMatch = out.match(/Video ID\s*:\s*(\S+)/);
    const urlMatch = out.match(/URL\s*:\s*(\S+)/);
    slot.status = 'scheduled';
    slot.videoId = idMatch ? idMatch[1] : null;
    slot.url = urlMatch ? urlMatch[1] : null;
    saveCalendar(calendar);
  } catch (err) {
    console.error(`[FAILED] ${slot.id}:`, err.stdout || err.message);
    process.exit(1);
  }
}

console.log('\nSEMUA SLOT SELESAI DIJADWALKAN!');
