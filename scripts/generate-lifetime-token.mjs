import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function loadEnvFiles() {
  for (const fileName of ['.env', '.env.local']) {
    const envPath = path.join(rootDir, fileName);
    if (!fs.existsSync(envPath)) continue;
    const content = fs.readFileSync(envPath, 'utf8');
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx !== -1) {
        const key = trimmed.slice(0, eqIdx).trim();
        let val = trimmed.slice(eqIdx + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (!process.env[key]) {
          process.env[key] = val;
        }
      }
    }
  }
}

loadEnvFiles();

const secret = process.env.SESSION_SECRET?.trim();
if (!secret) {
  console.error('SESSION_SECRET is required to generate a lifetime token. Set it in .env or .env.local.');
  process.exit(1);
}
const sessionEpoch = (process.env.SESSION_EPOCH || 'web-only-v2').trim();
const userId = process.argv[2] || 'owner';

const payload = JSON.stringify({
  authenticated: true,
  userId,
  client: 'web',
  ver: sessionEpoch,
  issuedAt: Date.now(),
  expiresAt: 0,
});

const base64Payload = Buffer.from(payload).toString('base64url');
const signature = crypto.createHmac('sha256', secret).update(base64Payload).digest('hex');
const token = `${base64Payload}.${signature}`;

console.log('='.repeat(70));
console.log("SAM'SPACE WEB-ONLY SESSION TOKEN GENERATED");
console.log('='.repeat(70));
console.log(`User ID:        ${userId}`);
console.log(`Session Epoch:  ${sessionEpoch}`);
console.log('Secret:         From SESSION_SECRET');
console.log('-'.repeat(70));
console.log('\nToken:');
console.log(token);
console.log('\n' + '-'.repeat(70));
console.log('Browser Storage:');
console.log(`   Cookie: np_session=${token}`);
console.log('   localStorage np_session_token (with x-samsspace-client web header)');
console.log('='.repeat(70));
