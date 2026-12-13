import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { exportFiles } from './export.mjs';

const capture = readFileSync(new URL('./screenshots.mjs', import.meta.url), 'utf8');
const native = readFileSync(new URL('./native.mjs', import.meta.url), 'utf8');
const json = (data) => JSON.stringify(data, null, 2) + '\n';
const trim = (s, n) => [...s].slice(0, n).join('');
export async function releaseFiles(spec, id, version) {
  const appId = 'com.example.studio.a' + id.replaceAll('-', '');
  const appName =
    spec.name
      .replace(/[^A-Za-z0-9 ]/g, '')
      .trim()
      .slice(0, 30) || 'Studio App';
  const pkg = {
    name: 'studio-mobile-' + id,
    private: true,
    version: '1.0.' + version,
    engines: { node: '>=22' },
    scripts: {
      'add:android': 'cap add android && node native.mjs android && cap sync android',
      'add:ios': 'cap add ios && node native.mjs ios && cap sync ios',
      sync: 'cap sync',
      screenshots: 'node screenshots.mjs',
      'android:debug': 'cap sync android && cd android && ./gradlew assembleDebug',
      'android:bundle': 'cap sync android && cd android && ./gradlew bundleRelease',
      'ios:simulator':
        'cap sync ios && xcodebuild -project ios/App/App.xcodeproj -scheme App -sdk iphonesimulator -destination "generic/platform=iOS Simulator" CODE_SIGNING_ALLOWED=NO build',
      'ios:archive':
        'cap sync ios && xcodebuild -project ios/App/App.xcodeproj -scheme App -destination "generic/platform=iOS" -archivePath output/App.xcarchive archive',
    },
    dependencies: { '@capacitor/core': '8.7.1', '@capacitor/ios': '8.7.1', '@capacitor/android': '8.7.1' },
    devDependencies: { '@capacitor/cli': '8.7.1', playwright: '1.61.1' },
  };
  const empty = { ...spec, collections: spec.collections.map((c) => ({ ...c, records: [] })) };
  const html = exportFiles(empty, id, version)
    ['index.html'].replace('korlix-app-' + id + '-v' + version, 'korlix-app-' + id)
    .replace(
      'Built with KORLIX · Local prototype · Data stays in this browser. Initial records are fictional samples.',
      'On-device workspace · Your records stay on this device.',
    )
    .replace('Reset sample data', 'Clear local records')
    .replace(
      'Replace all your local entries with the original sample records?',
      'Delete all entries on this device?',
    )
    .replace(
      '</style>',
      'body{padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)}</style>',
    );
  const files = {
    'package.json': json(pkg),
    'capacitor.config.json': json({ appId, appName, webDir: 'www' }),
    'www/index.html': html,
    'native.mjs': native,
    'screenshots.mjs': capture,
    'demo/index.html': exportFiles(spec, id, version, true)['index.html'],
    'listing/store-draft.json': json({
      version,
      name: trim(spec.name, 30),
      subtitle: trim(spec.tagline, 30),
      shortDescription: trim(spec.tagline, 80),
      description: spec.description,
      releaseNotes: spec.changes.join('\n'),
      sections: spec.collections.map((c) => c.label),
      supportUrl: null,
      privacyPolicyUrl: null,
    }),
    'listing/data-inventory.json': json(empty.collections.map(({ label, fields }) => ({ label, fields }))),
    'README.md': [
      '# Mobile release kit · version ' + version,
      '',
      'The mobile client starts with empty on-device collections. The private KORLIX data workspace, memberships, checkout and 2MEETU stay in the signed-in hub and hosted portal. No customer records or credentials are exported. The demo folder holds illustrative data for screenshots only. Review all content before sharing.',
      '',
      '## Prepare the project',
      '1. Use Node 22 or newer. Replace the placeholder appId with a unique identifier you own and review the appName in capacitor.config.json. Keep this ID for upgrades.',
      '2. Run npm install, npx playwright install chromium and npm run screenshots. Review the PNG previews and replace them with device captures where required.',
      '3. With Android Studio and a compatible JDK and SDK installed, run npm run add:android once. Use npm run android:debug to test. Set the version code and release signing in Android Studio before running npm run android:bundle.',
      '4. On macOS with Xcode, run npm run add:ios once and npm run ios:simulator. Set your team, bundle ID, build number and signing in Xcode. Run npm run ios:archive when ready.',
      '5. Keep native projects and signing settings for future updates. Test data migration and backups before replacing www and running npm run sync.',
      '',
      '## Review before submitting',
      'Check accessibility, icons, launch assets, offline storage, local data deletion and export on real devices. Verify the draft text, age rating, rights, privacy policy, data disclosures, support URL, reviewer instructions and payment rules for your actual app. Remove unsupported claims. Review and approve each release separately. Nothing in this package signs or submits automatically.',
      '',
    ].join('\n'),
  };
  const letters = appName
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);
  const svg = Buffer.from(
    '<svg width="1024" height="1024" xmlns="http://www.w3.org/2000/svg"><rect width="1024" height="1024" fill="' +
      spec.accent +
      '"/><path d="M0 900 Q500 550 1024 720 V1024 H0 Z" fill="#000" opacity=".17"/><circle cx="512" cy="512" r="338" fill="#101526" opacity=".78"/><text x="512" y="615" font-family="DejaVu Sans,sans-serif" font-size="292" font-weight="700" fill="white" text-anchor="middle">' +
      letters +
      '</text></svg>',
  );
  for (const size of [1024, 512, 432, 324, 216, 162, 108, 192, 144, 96, 72, 48]) {
    files['icons/' + size + '.png'] = await sharp(svg).resize(size).removeAlpha().png().toBuffer();
  }
  return files;
}
