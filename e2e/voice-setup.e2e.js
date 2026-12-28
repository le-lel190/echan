import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, menuVoiceEnv } from './helpers.js';

test('first voice selection shows size and cancels without touching Japanese or downloading', async () => {
  const env = menuVoiceEnv(test.info().outputPath('home'));
  const file = path.join(env.ECHAN_HOME, 'config.json');
  const saved = {
    voice: true,
    bubble: true,
    tts: { language: 'ja', model: 'irodori-tts-v5', voice: 'echan-calm' },
  };
  writeFileSync(file, JSON.stringify(saved));
  const { app, page } = await launch({
    ...env,
    ECHAN_KITTEN_PYTHON: '',
    ECHAN_KITTEN_CACHE: '',
    ECHAN_VOX_SERVER: process.execPath,
    ECHAN_VOX_DIR: path.join(env.ECHAN_HOME, 'mandarin'),
  });
  try {
    for (const index of [1, 2]) {
      const setup = app.waitForEvent('window', { timeout: 10000 });
      await app.evaluate((_electron, i) => {
        const menu = /** @type {any} */ (globalThis).__echanTray();
        menu.find((/** @type {any} */ item) => item.label === 'Voice language').submenu[i].click();
      }, index);
      const dialog = await setup;
      await expect(dialog.locator('#detail')).toContainText(
        index === 1 ? 'KittenTTS 2' : 'VoxCPM2'
      );
      await expect(dialog.locator('#detail')).toContainText('GB');
      await expect(dialog.getByRole('button', { name: 'Download & set up' })).toBeVisible();
      await dialog.screenshot({ path: test.info().outputPath('setup-' + index + '.png') });
      if (index === 1) await dialog.getByRole('button', { name: 'Cancel' }).click();
      else await dialog.close();
      await expect
        .poll(() =>
          app.evaluate(
            () =>
              /** @type {any} */ (globalThis)
                .__echanTray()
                .find((/** @type {any} */ item) => item.label === 'Voice language').enabled
          )
        )
        .toBe(true);
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(saved);
      await expect(page.locator('#bubble')).toHaveAttribute('lang', 'ja');
      expect(existsSync(path.join(env.ECHAN_HOME, 'voice-tools'))).toBe(false);
    }
  } finally {
    await app.close();
  }
});
