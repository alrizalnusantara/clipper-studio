const fs = require('fs');
const path = require('path');
const http = require('http');
const { exec } = require('child_process');
module.paths.push(path.join(process.env.LOCALAPPDATA || 'C:\\Users\\alrizal\\AppData\\Local', 'clipper-studio-deps', 'node_modules'));
const { google } = require('googleapis');

const CLIENT_SECRET_PATH = path.join(__dirname, 'client_secret.json');
const TOKEN_PATH = path.join(__dirname, 'youtube_token.json');
const REDIRECT_PORT = 3456;
const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}/oauth2callback`;
const SCOPES = ['https://www.googleapis.com/auth/youtube.upload'];

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      const val = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
      args[key] = val;
    }
  }
  return args;
}

function loadOAuthClient() {
  if (!fs.existsSync(CLIENT_SECRET_PATH)) {
    console.error(`\n[ERROR] File client_secret.json belum ditemukan di:\n  ${CLIENT_SECRET_PATH}\n`);
    console.error('Download OAuth 2.0 Client ID (Desktop app) dari Google Cloud Console lalu simpan dengan nama client_secret.json di folder clipper-studio.');
    process.exit(1);
  }
  const raw = JSON.parse(fs.readFileSync(CLIENT_SECRET_PATH, 'utf8'));
  const creds = raw.installed || raw.web;
  if (!creds || !creds.client_id || !creds.client_secret) {
    console.error('[ERROR] Format client_secret.json tidak valid. Pastikan memilih tipe "Desktop app" saat membuat OAuth Client ID.');
    process.exit(1);
  }
  return new google.auth.OAuth2(creds.client_id, creds.client_secret, REDIRECT_URI);
}

async function authorize(oauth2Client) {
  if (fs.existsSync(TOKEN_PATH)) {
    const token = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8'));
    oauth2Client.setCredentials(token);
    return oauth2Client;
  }

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: SCOPES
  });

  console.log('\n=== LOGIN YOUTUBE (HANYA SEKALI) ===');
  console.log('Buka link ini di browser untuk mengizinkan upload ke channel YouTube Anda:\n');
  console.log(authUrl + '\n');

  // Auto-open browser on Windows
  exec(`start "" "${authUrl}"`);

  const code = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const u = new URL(req.url, `http://localhost:${REDIRECT_PORT}`);
        if (u.pathname === '/oauth2callback') {
          const authCode = u.searchParams.get('code');
          const err = u.searchParams.get('error');
          if (err) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<h2>Login dibatalkan: ${err}</h2>`);
            server.close();
            return reject(new Error(err));
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<h2>Berhasil terhubung ke YouTube! Anda bisa tutup tab ini dan kembali ke terminal.</h2>');
          server.close();
          return resolve(authCode);
        }
      } catch (e) {
        reject(e);
      }
    });
    server.listen(REDIRECT_PORT, () => {
      console.log(`Menunggu callback OAuth di ${REDIRECT_URI} ...`);
    });
  });

  const { tokens } = await oauth2Client.getToken(code);
  oauth2Client.setCredentials(tokens);
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(tokens, null, 2), 'utf8');
  console.log(`Token tersimpan di ${TOKEN_PATH} — upload berikutnya 100% otomatis!\n`);
  return oauth2Client;
}

function resolveVideoSpec(args) {
  if (args.project && args.clip) {
    const metaPath = path.join(__dirname, 'output', `vizard_${args.project}`, 'clips_metadata.json');
    if (!fs.existsSync(metaPath)) {
      throw new Error(`Metadata Vizard tidak ditemukan: ${metaPath}`);
    }
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const idx = Number(args.clip) - 1;
    const clip = meta.clips[idx];
    if (!clip) {
      throw new Error(`Clip #${args.clip} tidak ditemukan (tersedia 1..${meta.clips.length})`);
    }
    const rawTitle = args.title || clip.title || `Clip #${args.clip}`;
    const title = /#shorts/i.test(rawTitle) ? rawTitle : `${rawTitle} #shorts`;
    const description = args.desc || [
      clip.viralReason || rawTitle,
      '',
      'Menurut kalian gimana? Tulis di komentar!',
      '',
      '#shorts #youtubeshorts #clipper #viral'
    ].join('\n');

    return {
      filePath: clip.file,
      title: title.slice(0, 100),
      description,
      tags: (args.tags ? args.tags.split(',') : ['shorts', 'youtubeshorts', 'clipper', 'viral']),
      privacyStatus: args['publish-at'] ? 'private' : (args.privacy || 'public'),
      publishAt: args['publish-at'] || undefined,
      categoryId: args.category || '22',
      thumbnailPath: args.thumbnail ? path.resolve(__dirname, args.thumbnail) : (clip.thumbnail || undefined)
    };
  }

  if (args.file) {
    const filePath = path.resolve(__dirname, args.file);
    if (!fs.existsSync(filePath)) {
      throw new Error(`File video tidak ditemukan: ${filePath}`);
    }
    const rawTitle = args.title || path.basename(filePath, path.extname(filePath));
    const title = /#shorts/i.test(rawTitle) ? rawTitle : `${rawTitle} #shorts`;
    return {
      filePath,
      title: title.slice(0, 100),
      description: args.desc || '#shorts #youtubeshorts',
      tags: args.tags ? args.tags.split(',') : ['shorts', 'youtubeshorts'],
      privacyStatus: args['publish-at'] ? 'private' : (args.privacy || 'public'),
      publishAt: args['publish-at'] || undefined,
      categoryId: args.category || '22',
      thumbnailPath: args.thumbnail ? path.resolve(__dirname, args.thumbnail) : undefined
    };
  }

  console.error('Usage:');
  console.error('  node upload_youtube.js --project <projectId> --clip <1..N> [--privacy public|unlisted|private]');
  console.error('  node upload_youtube.js --file <path.mp4> --title "Judul" [--desc "Deskripsi"] [--privacy public]');
  console.error('  node upload_youtube.js --auth-only   (login saja tanpa upload)');
  process.exit(1);
}

async function main() {
  const args = parseArgs(process.argv);
  const oauth2Client = loadOAuthClient();
  await authorize(oauth2Client);

  if (args['auth-only']) {
    console.log('Autentikasi YouTube berhasil!');
    return;
  }

  const spec = resolveVideoSpec(args);
  const youtube = google.youtube({ version: 'v3', auth: oauth2Client });

  console.log(`Meng-upload: ${spec.filePath}`);
  console.log(`Judul      : ${spec.title}`);
  console.log(`Privasi    : ${spec.privacyStatus}${spec.publishAt ? ` (Terjadwal: ${spec.publishAt})` : ''}`);

  const statusBody = {
    privacyStatus: spec.privacyStatus,
    selfDeclaredMadeForKids: false
  };
  if (spec.publishAt) {
    statusBody.publishAt = spec.publishAt;
  }

  const fileSize = fs.statSync(spec.filePath).size;
  const res = await youtube.videos.insert(
    {
      part: ['snippet', 'status'],
      requestBody: {
        snippet: {
          title: spec.title,
          description: spec.description,
          tags: spec.tags,
          categoryId: spec.categoryId
        },
        status: statusBody
      },
      media: {
        body: fs.createReadStream(spec.filePath)
      }
    },
    {
      onUploadProgress: (evt) => {
        const pct = ((evt.bytesRead / fileSize) * 100).toFixed(1);
        process.stdout.write(`\rProgress upload: ${pct}%`);
      }
    }
  );

  console.log('\n\n=== UPLOAD BERHASIL! ===');
  console.log(`Video ID : ${res.data.id}`);
  console.log(`URL      : https://youtube.com/shorts/${res.data.id}`);

  if (spec.thumbnailPath && fs.existsSync(spec.thumbnailPath)) {
    try {
      await youtube.thumbnails.set({
        videoId: res.data.id,
        media: { body: fs.createReadStream(spec.thumbnailPath) }
      });
      console.log(`Thumbnail: OK (${path.basename(spec.thumbnailPath)})`);
    } catch (thumbErr) {
      console.warn(`[WARN] Custom thumbnail API skipped (Shorts uses frame 0): ${thumbErr.message}`);
    }
  }
}

main().catch((err) => {
  console.error('\n[UPLOAD ERROR]', err.response?.data || err.message || err);
  process.exit(1);
});
