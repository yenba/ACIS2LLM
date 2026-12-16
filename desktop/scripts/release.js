import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import os from 'os';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const packageJsonPath = path.join(rootDir, 'package.json');
const tauriConfPath = path.join(rootDir, 'src-tauri', 'tauri.conf.json');
const cargoTomlPath = path.join(rootDir, 'src-tauri', 'Cargo.toml');

// Usage: node scripts/release.js [major|minor|patch] [--install]
// --install copies the built app into ~/Applications. Without it the app is
// only built.
const args = process.argv.slice(2);
const install = args.includes('--install');
const bumpType = args.find((a) => !a.startsWith('--')) || 'patch';
if (!['major', 'minor', 'patch'].includes(bumpType)) {
  console.error('Invalid bump type. Use "major", "minor", or "patch".');
  process.exit(1);
}

// 1. Read current version from package.json
const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
let [major, minor, patch] = pkg.version.split('.').map(Number);

if (bumpType === 'major') {
  major++;
  minor = 0;
  patch = 0;
} else if (bumpType === 'minor') {
  minor++;
  patch = 0;
} else if (bumpType === 'patch') {
  patch++;
}

const newVersion = `${major}.${minor}.${patch}`;
console.log(`Bumping version to ${newVersion}...`);

// Keep the original version files so a failed build leaves no bump behind.
const versionFiles = [packageJsonPath, tauriConfPath, cargoTomlPath];
const originals = new Map(versionFiles.map((f) => [f, fs.readFileSync(f, 'utf8')]));
function restoreVersionFiles() {
  for (const [file, text] of originals) fs.writeFileSync(file, text);
  console.error('↩️  Restored the previous version numbers.');
}

// 2. Update package.json
pkg.version = newVersion;
fs.writeFileSync(packageJsonPath, JSON.stringify(pkg, null, 2) + '\n');
console.log('✅ Updated package.json');

// 3. Update tauri.conf.json
const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
tauriConf.version = newVersion;
fs.writeFileSync(tauriConfPath, JSON.stringify(tauriConf, null, 2) + '\n');
console.log('✅ Updated tauri.conf.json');

// 4. Update Cargo.toml
let cargoToml = fs.readFileSync(cargoTomlPath, 'utf8');
cargoToml = cargoToml.replace(/^version = ".*"/m, `version = "${newVersion}"`);
fs.writeFileSync(cargoTomlPath, cargoToml);
console.log('✅ Updated Cargo.toml');

// 5. Build Tauri App
console.log('\n🚀 Building Tauri App... (This may take a minute)');
const buildEnv = { ...process.env };
// This is a local release build: don't inherit CI=1 from the tool that ran it.
delete buildEnv.CI;

// Use a stable signing identity so macOS Keychain "Always Allow" decisions
// persist across app updates (ad-hoc signatures change with every build).
// Set APPLE_SIGNING_IDENTITY to choose one. Without it, an identity is only
// picked when exactly one code-signing identity exists, so an unrelated
// certificate is never used by accident.
if (!buildEnv.APPLE_SIGNING_IDENTITY) {
  const identityResult = spawnSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
  const identities = identityResult.status === 0
    ? [...identityResult.stdout.matchAll(/^\s*\d+\)\s+[0-9A-F]{40}\s+"([^"]+)"/gm)].map((m) => m[1])
    : [];
  if (identities.length === 1) {
    buildEnv.APPLE_SIGNING_IDENTITY = identities[0];
  } else if (identities.length > 1) {
    console.error('❌ Several code-signing identities found. Set APPLE_SIGNING_IDENTITY to one of:');
    for (const id of identities) console.error(`   ${id}`);
    restoreVersionFiles();
    process.exit(1);
  } else {
    console.log('⚠️  No code-signing identity found; the app will be signed ad hoc.');
  }
}
if (buildEnv.APPLE_SIGNING_IDENTITY) {
  console.log(`🔐 Signing with: ${buildEnv.APPLE_SIGNING_IDENTITY}`);
}
const buildResult = spawnSync('npm', ['run', 'tauri', 'build'], {
  stdio: 'inherit',
  cwd: rootDir,
  env: buildEnv
});

if (buildResult.status !== 0) {
  console.error('❌ Build failed!');
  restoreVersionFiles();
  process.exit(1);
}

const appName = 'ACIS Chat.app';
const sourceAppPath = path.join(rootDir, 'src-tauri', 'target', 'release', 'bundle', 'macos', appName);
if (!install) {
  console.log(`\n✅ Built ${appName} v${newVersion} at ${sourceAppPath}`);
  console.log('   Run with --install to copy it into ~/Applications.');
  process.exit(0);
}

// 6. Deploy to ~/Applications
const destAppPath = path.join(os.homedir(), 'Applications', appName);

// Ensure ~/Applications exists
const appsDir = path.join(os.homedir(), 'Applications');
if (!fs.existsSync(appsDir)) {
  fs.mkdirSync(appsDir, { recursive: true });
}

console.log(`\n📦 Copying to ${destAppPath}...`);
const rsyncResult = spawnSync('rsync', ['-av', '--delete', `${sourceAppPath}/`, destAppPath], {
  stdio: 'inherit',
});

if (rsyncResult.status !== 0) {
  console.error('❌ Failed to copy application.');
  process.exit(1);
}

console.log(`\n🎉 Successfully released and installed ${appName} v${newVersion}!`);
