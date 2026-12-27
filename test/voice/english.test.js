import { describe, test, expect, vi, afterEach } from 'vitest';
import { loadConfig } from '../../src/voice/config.js';
import { englishProse, redactReply, toSpeech } from '../../src/voice/speech.js';
import { sayLine, speakJob, heardAll } from '../../src/voice/say.js';
import { handleStop, selectProgress } from '../../src/voice/hook.js';
import { bubbleLines } from '../../src/daemon/avatar.js';
import * as workers from '../../src/voice/english.js';

const config = (english = true) =>
  loadConfig('test.json', {
    read: () =>
      JSON.stringify({ tts: { english, gapMs: 0, fadeMs: 0, jev: false }, progress: true }),
  });
const line =
  'Oh, you fixed it already? Let me see. Nice work. All the tests passed, even the one that kept failing yesterday.';
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('opt-in English', () => {
  test.each([
    '`API_KEY:`',
    '`API_KEY` =',
    '**`API_KEY:`**',
    '<strong>password:</strong>',
    '<b>password</b>:',
    '<code>token:</code>',
    '<strong><code>password:</code></strong>',
    '<strong><code>password</code>:</strong>',
    '<strong> <code>password:</code> </strong>',
    '[token:](docs/foo\\(bar\\).md)',
    '[X-Auth-Token:](https://example.org)',
    '[`API_KEY`](docs) =',
    '<strong>"password":</strong>',
    '<span>password</span><span>:</span>',
    '[password:](docs/foo(bar).md)',
    '[API_KEY:](https://example.org/a(b(c)d))',
  ])('redacts %s before removing markup on every output', async (label) => {
    const text = 'Look. ' + label + ' testvalue Next.';
    const raw = { last_assistant_message: text };
    const start = vi.fn();
    await handleStop({ harness: 'dsh', event: 'stop', raw }, config(), {
      up: async () => true,
      start,
    });
    const picked = selectProgress({ harness: 'dsh', event: 'post_tool', raw }, config(), {
      isPlaying: () => false,
      readState: () => ({}),
    });
    expect(start).toHaveBeenCalledOnce();
    expect(picked.ok).toBe(true);
    if (!picked.ok) return;
    const manual = sayLine('[whisper] ' + text, config());
    expect(manual.ok).toBe(true);
    const bubble = await bubbleLines(picked.redacted, config(), {
      clean: picked.clean,
      harness: 'dsh',
      log: vi.fn(),
    });
    for (const result of [
      start.mock.calls[0][0],
      picked.requests,
      picked.redacted,
      manual,
      bubble,
    ]) {
      expect(JSON.stringify(result)).not.toContain('testvalue');
      expect(JSON.stringify(result)).toContain('Next.');
    }
  });
  test.each([
    'password: <span><span>foo</span>testvalue</span>',
    '<strong>"password":</strong> "testvalue"',
    '**password:** `testvalue!`',
  ])('keeps the warning after %s', (assignment) => {
    const text = 'Look. ' + assignment + ' Never deploy.';
    for (const out of [
      redactReply(text, true),
      toSpeech(text, config()),
      sayLine('[whisper] ' + text, config()),
    ]) {
      expect(JSON.stringify(out)).not.toContain('testvalue');
      expect(JSON.stringify(out)).toContain('Never deploy.');
    }
  });
  test('preserves both halves of bold headings and the safe text after inline code', () => {
    const ja = '**実行結果:** テストが通ったよ！';
    expect(toSpeech(ja, config())).toEqual(toSpeech(ja, config(false)));
    expect(toSpeech('**Quick update:** All tests passed!', config())).toEqual([
      'Quick update: All tests passed!',
    ]);
    const text = 'Done running `pnpm test`. **token:** 秘密の値 Everything passed!';
    expect(toSpeech(text, config()).join(' ')).toContain('Everything passed!');
    expect(toSpeech(text, config()).join(' ')).not.toContain('秘密');
  });
  test('also masks HTML-wrapped values before a mixed Japanese reply reaches the writer', async () => {
    const text =
      '日本語でテストします。'.repeat(12) +
      '<strong>password:</strong> <code>testvalue more</code> Next.';
    const reply = redactReply(text, true);
    expect(reply).not.toContain('testvalue');
    expect(reply).not.toContain('more');
    expect(reply).toContain('Next.');
    const parts = vi.fn(() => [Promise.resolve({ requests: ['確認しました。'], tags: [null] })]);
    await bubbleLines(reply, config(), { harness: 'codex', parts, log: vi.fn() });
    expect(parts).toHaveBeenCalledOnce();
    expect(JSON.stringify(parts.mock.calls)).not.toContain('testvalue');
  });
  test.each([
    'API_KEY=testvalue',
    'password: testvalue',
    '**token:** testvalue',
    'password: testvalue, token: testvalue',
    'API_KEY=testvalue; password: testvalue.',
    '"password": "testvalue"',
  ])('skips a masked assignment alone %s', (text) => {
    expect(toSpeech(text, config())).toEqual([]);
    expect(sayLine('[whisper] ' + text, config()).ok).toBe(false);
  });
  test.each(['irodori-tts-v5-pdd2', 'irodori-tts-40', 'drama-3-ja'])(
    'selects whisper after cleaning Japanese link destinations on %s',
    (model) => {
      const cfg = loadConfig('stub', {
        read: () => JSON.stringify({ tts: { english: true, model } }),
      });
      for (const label of ['docs', 'Docs']) {
        expect(sayLine('[' + label + '](日本語.md "Read this") for details.', cfg)).toMatchObject({
          ok: true,
          tag: null,
          english: true,
          requests: [label + ' for details.'],
        });
        expect(sayLine('[' + label + '](./日本語.md) for details.', cfg)).toMatchObject({
          ok: true,
          tag: null,
          english: true,
          requests: [label + ' for details.'],
        });
      }
      for (const line of [
        'Please read [Docs](./日本語.md). **password:** testvalue',
        'See `docs/手順.md` for details.',
      ]) {
        const parsed = sayLine('[whisper] ' + line, cfg);
        expect(parsed).toMatchObject({ ok: true, tag: '[囁き]' });
        expect(JSON.stringify(parsed)).not.toMatch(/testvalue|whisper|手順|日本語/);
      }
    }
  );
  test('English checks normalize accents and titles without borrowing a missing sentence from later words', () => {
    expect(
      heardAll(
        'Wait. We cannot wait for the next release.',
        'We cannot wait for the next release.',
        0.65,
        true
      )
    ).toBe(false);
    expect(
      heardAll(
        'Wait. We cannot wait for the next release.',
        'Wait, we cannot wait for the next release.',
        0.65,
        true
      )
    ).toBe(true);
    expect(heardAll('See you at the café.', 'See you at the cafe.', 0.65, true)).toBe(true);
    expect(heardAll('Dr. Smith is here.', 'Doctor Smith is here.', 0.65, true)).toBe(true);
  });
  test.each(['irodori-tts-v5-pdd2', 'irodori-tts-v5', 'irodori-tts-40', 'drama-3-ja'])(
    'keeps scoped Japanese scripts on the existing %s route',
    (model) => {
      const base = loadConfig('test.json', { read: () => JSON.stringify({ tts: { model } }) });
      for (const text of [
        '[囁き][soft inhale]<slow>おやすみ。</slow>',
        '[囁き][soft inhale]<slow>(おやすみ。)</slow>',
        '[囁き][soft inhale]<slow>(3、2、1。)</slow>',
        '[soft inhale]<soft>しのくん。</soft>OK？',
        '[優しく]<soft>今日はね。</soft>Thank you!',
        '[囁き]<slow>3、2、1。</slow>',
      ]) {
        const actual = sayLine(text, { ...base, english: true });
        expect(actual).toEqual(sayLine(text, base));
        if (actual.ok) expect(englishProse(actual.requests.join(' '))).toBe(false);
      }
    }
  );
  test.each(['irodori-tts-v5-pdd2', 'irodori-tts-40', 'drama-3-ja'])(
    'does not turn native stage directions into English on %s',
    (model) => {
      const base = loadConfig('stub', { read: () => JSON.stringify({ tts: { model } }) });
      for (const line of [
        '[囁き][soft inhale](おやすみ。)',
        '[囁き][soft inhale](3、2、1。)',
        '[囁き]<slow>[pause](おやすみ。): 3、2、1。</slow>',
      ]) {
        expect(sayLine(line, { ...base, english: true })).toEqual(sayLine(line, base));
      }
    }
  );
  test('redacts assignments in mixed native lines without dropping dialogue or leaking to the writer', () => {
    const cfg = loadConfig('stub', {
      read: () => JSON.stringify({ tts: { english: true, model: 'irodori-tts-v5-pdd2' } }),
    });
    for (const label of [
      '`API_KEY:` testvalue',
      '**password:** testvalue',
      '<strong>password:</strong> testvalue',
      'password: <slow>testvalue</slow>',
    ]) {
      const text = '[soft inhale]日本語。' + label + ' Next.';
      const result = sayLine(text, cfg);
      expect(result).toMatchObject({ ok: true });
      expect(JSON.stringify(result)).toContain('日本語');
      expect(JSON.stringify(result)).not.toContain('testvalue');
      expect(redactReply(text, true)).not.toContain('testvalue');
    }
  });
  test('preserves the words inside a scoped English line', () => {
    expect(sayLine('[whisper]<slow>Close your eyes.</slow> Good night.', config())).toMatchObject({
      ok: true,
      tag: '[囁き]',
      requests: ['Close your eyes. Good night.'],
    });
  });
  test('keeps parenthesized Japanese after native v5 events', () => {
    const base = loadConfig('test.json', {
      read: () => JSON.stringify({ tts: { model: 'irodori-tts-v5-pdd2' } }),
    });
    for (const text of [
      '[囁き][soft inhale](おやすみ。)',
      '[囁き][soft inhale](3、2、1。)',
      '[囁き]<slow>[soft inhale](おやすみ。): 3、2、1。</slow>',
      '[囁き]<slow>[soft inhale](3、2、1。): 3、2、1。</slow>',
    ]) {
      expect(sayLine(text, { ...base, english: true })).toEqual(sayLine(text, base));
    }
  });
  test.each([
    'password: <slow>testvalue</slow>',
    'API_KEY=<soft>testvalue</soft>',
    '**token:** <slow>testvalue</slow>',
  ])('redacts credentials inside scoped English requests: %s', (expr) => {
    const parsed = sayLine('[whisper] Hello. ' + expr, config());
    expect(parsed.ok).toBe(true);
    expect(JSON.stringify(parsed)).not.toContain('testvalue');
  });
  test.each([
    '__password:__',
    '***password:***',
    '[password:](https://example.org)',
    '[**password:**](link)',
    '~~__api_key:__~~',
    '__api_key__:',
    '_password:_',
  ])('masks %s before the first and second pass', (key) => {
    const text = 'Look. ' + key + ' testvalue Next.';
    expect(redactReply(text, true)).not.toContain('testvalue');
    expect(JSON.stringify(sayLine(text, config()))).not.toContain('testvalue');
    expect(toSpeech(text, config()).join(' ')).not.toContain('testvalue');
  });
  test('retries each sentence after a dropped quoted warning', async () => {
    const rest = 'The deployment is still running.';
    const input = '“Wait.” ' + rest;
    const synth = vi
      .spyOn(workers, 'englishTake')
      .mockResolvedValue({ pcm: Buffer.alloc(4 * 48000), rate: 24000 });
    const replies = [rest, 'Wait.', rest];
    vi.stubGlobal('fetch', async () => Response.json({ text: replies.shift() }));
    await speakJob({ requests: [input], harness: 'codex' }, config(), {
      play: vi.fn(),
      isAlive: () => true,
      log: vi.fn(),
    });
    expect(synth.mock.calls.map((args) => args[1])).toEqual([input, '“Wait.”', rest]);
  });
  test('progress bubble never gets a value after a bold assignment separator', async () => {
    const picked = selectProgress(
      {
        harness: 'dsh',
        event: 'post_tool',
        raw: { last_assistant_message: 'Hi. **password:** testvalue Next.' },
      },
      config(),
      { isPlaying: () => false, readState: () => ({}) }
    );
    expect(picked.ok).toBe(true);
    if (picked.ok) {
      expect(picked.redacted).not.toContain('testvalue');
      expect(
        JSON.stringify(
          await bubbleLines(picked.redacted, config(), {
            clean: picked.clean,
            harness: 'dsh',
            log: vi.fn(),
          })
        )
      ).not.toContain('testvalue');
    }
  });
  test('protects a separator inside the bold key and retains following text', () => {
    expect(toSpeech('Look. **password:** testvalue Next.', config()).join(' ')).toBe(
      'Look. password: Next.'
    );
    expect(toSpeech('Hello token=testvalue world.', config()).join(' ')).toContain('world.');
  });
  test('redacts assignments exposed by Markdown and other cleanup before chunking', async () => {
    for (const key of [
      '**password**',
      '~~API_KEY~~',
      '[password](https://example.org)',
      '**api-key**',
    ]) {
      const text = 'Hello. ' + key + ': testvalue';
      const parsed = sayLine(text, config());
      expect(parsed).toMatchObject({ ok: true });
      expect(JSON.stringify(parsed)).not.toContain('testvalue');
      expect(toSpeech(text, config(), { clean: true }).join('')).not.toContain('testvalue');
      expect(
        JSON.stringify(await bubbleLines(text, config(), { harness: 'codex', log: vi.fn() }))
      ).not.toContain('testvalue');
    }
  });
  test('rejects a lost sentence even if total coverage is high', () => {
    const rest = 'The deployment is still running.';
    expect(heardAll('Wait. ' + rest, rest, 0.65, true)).toBe(false);
    expect(heardAll('Wait. Wait. ' + rest, 'Wait, ' + rest, 0.65, true)).toBe(false);
    expect(heardAll('Wait. ' + rest, 'Wait, the deployment is still running', 0.65, true)).toBe(
      true
    );
  });
  test('keeps Japanese defaults and mixed technical replies unchanged', () => {
    expect(toSpeech(line, config(false))).toEqual([]);
    const ja = 'テストが通ったよ。Run this now. PRも出すね。';
    expect(toSpeech(ja, config())).toEqual(toSpeech(ja, config(false)));
    expect(toSpeech('你好世界', config())).toEqual(toSpeech('你好世界', config(false)));
    expect(toSpeech('1234', config())).toEqual([]);
  });
  test('packs English at word boundaries and preserves spaces while protecting secrets', () => {
    expect(toSpeech(line, config())).toEqual([line]);
    expect(toSpeech("I'll check. We'll see.", config())).toEqual(["I'll check. We'll see."]);
    expect(sayLine("[whisper] I'll be here.", config())).toMatchObject({
      requests: ["I'll be here."],
    });
    expect(toSpeech('One sentence. Another sentence.', { ...config(), maxChars: 14 })).toEqual([
      'One sentence.',
    ]);
    expect(toSpeech('My cat is sleeping. My token is here.', config()).join(' ')).toContain(
      'My cat'
    );
    expect(
      toSpeech(
        'Hello. token=superprivatevalue123\n```js\nfoo()\n```\nhttps://example.com',
        config()
      ).join(' ')
    ).not.toMatch(/superprivate|foo|example/);
    expect(toSpeech('`main`', config())).toEqual([]);
    expect(toSpeech('Hello. '.repeat(90), config()).every((r) => r.length <= 140)).toBe(true);
    expect(
      toSpeech('word '.repeat(100), { ...config(), maxChars: 80 }).join(' ').length
    ).toBeLessThanOrEqual(80);
  });
  test('also handles progress and dialogue without Japanese rewrites', async () => {
    const picked = selectProgress(
      { harness: 'dsh', event: 'post_tool', raw: { last_assistant_message: line } },
      config(),
      { isPlaying: () => false, readState: () => ({}) }
    );
    expect(picked).toMatchObject({ ok: true, requests: [line] });
    const parts = vi.fn();
    const lines = await bubbleLines(line.repeat(3), config(), {
      parts,
      harness: 'codex',
      log: vi.fn(),
    });
    expect(lines.length).toBeGreaterThan(0);
    expect(parts).not.toHaveBeenCalled();
  });
  test('maps manual whisper cues, preserves Japanese and rejects unsupported tags', () => {
    for (const tag of ['[whisper]', '[whispers]', '[囁き]']) {
      expect(sayLine(tag + ' Hey, Shino. Rest your head.', config())).toEqual({
        ok: true,
        english: true,
        tag: '[囁き]',
        requests: ['Hey, Shino. Rest your head.'],
      });
    }
    expect(sayLine('[gentle] Hey!', config())).toMatchObject({ ok: true, tag: '[優しく]' });
    expect(sayLine('[囁き]おやすみ。', config())).toEqual(
      sayLine('[囁き]おやすみ。', config(false))
    );
    expect(sayLine('[unknown] Hi', config()).ok).toBe(false);
    expect(sayLine('[whisper] token=superprivatevalue123', config()).ok).toBe(false);
  });
  test('English QA detects missing endings while accepting case and punctuation', () => {
    expect(heardAll('Hello there, my friend!', 'Hello there, my sister!', 0.65, true)).toBe(false);
    expect(heardAll('Hey, Shino!', 'hey shino.', 0.65, true)).toBe(true);
  });
  test.each([false, true])(
    'routes to English worker with English ASR, whisper=%s',
    async (whisper) => {
      const synth = vi
        .spyOn(workers, 'englishTake')
        .mockResolvedValue({ pcm: Buffer.alloc(8 * 48000 * 2), rate: 48000 });
      const fetch = vi.fn(async () => Response.json({ text: line }));
      vi.stubGlobal('fetch', fetch);
      const play = vi.fn();
      await speakJob(
        {
          requests: [line],
          reply: line,
          harness: 'codex',
          ...(whisper ? { tags: ['[囁き]'] } : {}),
        },
        config(),
        { play, isAlive: () => true, log: vi.fn() }
      );
      expect(synth).toHaveBeenCalledTimes(1);
      expect(synth).toHaveBeenCalledWith(
        expect.anything(),
        line,
        whisper,
        undefined,
        expect.any(Function)
      );
      expect(play).toHaveBeenCalledOnce();
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining('/transcriptions'),
        expect.objectContaining({ body: expect.any(FormData) })
      );
      expect(/** @type {any} */ (fetch.mock.calls)[0][1].body.get('language')).toBe('en');
    }
  );
});

test('English QA folds accents and keeps repeated final words before contractions', () => {
  expect(heardAll('Ete.', 'Été.', 0.65, true)).toBe(true);
  expect(heardAll('We are on it. It is ready.', "We are on it. It's ready.", 0.65, true)).toBe(
    true
  );
  expect(heardAll('We are on it. It’s ready.', 'We are on it. It is ready.', 0.65, true)).toBe(
    true
  );
  expect(heardAll('We are on it. It is ready.', "We are on. It's ready.", 0.65, true)).toBe(false);
});

test.each(['[囁き]<slow>[sigh](3、2、1。)</slow>', '[囁き][concerned]<slow>(3、2、1。)</slow>'])(
  'a native countdown with %s still uses the Japanese engine',
  (text) => {
    const ja = loadConfig('stub', {
      read: () => JSON.stringify({ tts: { model: 'irodori-tts-v5-pdd2' } }),
    });
    expect(sayLine(text, { ...ja, english: true })).toEqual(sayLine(text, ja));
  }
);

test('free-form v5 dialogue remains native in an English-enabled profile', () => {
  const ja = loadConfig('stub', {
    read: () => JSON.stringify({ tts: { model: 'irodori-tts-v5-pdd2' } }),
  });
  const text = '[囁き]<slow>[tired](Hello!)</slow>';
  expect(sayLine(text, { ...ja, english: true })).toEqual(sayLine(text, ja));
});
