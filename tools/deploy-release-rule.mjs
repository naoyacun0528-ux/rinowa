import { readFile, writeFile } from 'node:fs/promises';
import { sign } from 'node:crypto';
const credential = process.env.GOOGLE_APPLICATION_CREDENTIALS;
if (!credential) throw new Error('Set GOOGLE_APPLICATION_CREDENTIALS to a private service credential file');
const key = JSON.parse(await readFile(credential, 'utf8'));
const project = JSON.parse(await readFile(new URL('../web/src/firebase-config.json', import.meta.url), 'utf8')).projectId;
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const jwt = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iss: key.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
const assertion = `${jwt}.${sign('RSA-SHA256', Buffer.from(jwt), key.private_key).toString('base64url')}`;
const token = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) })).json();
if (!token.access_token) throw new Error('Service authentication failed');
const headers = { Authorization: `Bearer ${token.access_token}`, 'Content-Type': 'application/json' };
async function request(path, method = 'GET', body) {
  const response = await fetch(`https://firebaserules.googleapis.com/v1/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const value = await response.json();
  if (!response.ok) throw new Error(`Rules API HTTP ${response.status}`);
  return value;
}
const name = `projects/${project}/releases/cloud.firestore`;
const release = await request(name);
const ruleset = await request(release.rulesetName);
const current = ruleset.source.files.find(file => file.name.endsWith('.rules'));
if (!current) throw new Error('The current Firestore rule source is unavailable');
const local = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8');
const block = /\s*\/\/ Public build metadata only\. Clients cannot announce or replace a release\.\s*match \/appReleases\/web \{\s*allow get: if true;\s*allow list, write: if false;\s*\}/;
const normalize = source => source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, '');
if (normalize(current.content) === normalize(local)) { console.log('Public release metadata rule is already deployed'); process.exit(0); }
if (normalize(current.content) !== normalize(local.replace(block, ''))) throw new Error('Live rules differ beyond the new release metadata block; deployment stopped');
if (process.env.RINOWA_RULE_BACKUP) await writeFile(process.env.RINOWA_RULE_BACKUP, current.content);
console.log('Verified that the only rule change is read-only public release metadata');
if (!process.argv.includes('--deploy')) process.exit(0);
const created = await request(`projects/${project}/rulesets`, 'POST', { source: { files: [{ name: current.name, content: local }] } });
if ((await request(name)).rulesetName !== release.rulesetName) throw new Error('The live rules changed during deployment; stopped');
const applied = await request(name, 'PATCH', { release: { name, rulesetName: created.name }, updateMask: 'rulesetName' });
if (applied.rulesetName !== created.name) throw new Error('Rule deployment verification failed');
console.log('Published the read-only public release metadata rule');
