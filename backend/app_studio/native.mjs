// Run from the generated Capacitor project's root after cap add.
import { copyFile, readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
if (process.argv[2] === 'android') {
  const root = 'android/app/src/main/res';
  for (const [density, size, fg] of [
    ['mdpi', 48, 108],
    ['hdpi', 72, 162],
    ['xhdpi', 96, 216],
    ['xxhdpi', 144, 324],
    ['xxxhdpi', 192, 432],
  ]) {
    for (const f of ['ic_launcher', 'ic_launcher_round', 'ic_launcher_foreground']) {
      await copyFile(
        'icons/' + (f.endsWith('foreground') ? fg : size) + '.png',
        join(root, 'mipmap-' + density, f + '.png'),
      );
    }
  }
  for (const dir of await readdir(root)) {
    if (dir.startsWith('drawable') && (await readdir(join(root, dir))).includes('splash.png'))
      await copyFile('icons/1024.png', join(root, dir, 'splash.png'));
  }
} else if (process.argv[2] === 'ios') {
  const assets = 'ios/App/App/Assets.xcassets/';
  for (const folder of ['AppIcon.appiconset', 'Splash.imageset']) {
    const root = assets + folder;
    const catalog = JSON.parse(await readFile(root + '/Contents.json', 'utf8'));
    for (const img of catalog.images) {
      if (!img.filename) continue;
      await copyFile('icons/1024.png', join(root, img.filename));
    }
  }
} else throw Error('Choose android or ios.');
