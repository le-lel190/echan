import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { afterEach, test, expect, vi } from 'vitest';
import { englishTake, stopEnglish, workerCommand } from '../../src/voice/english.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
const config = { speech: 'speech', synthTimeoutMs: 5000 };
function stub(delayClose = false) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn(),
  });
  if (!delayClose) child.kill.mockImplementation(() => child.emit('close', 0));
  vi.mocked(spawn).mockReturnValueOnce(/** @type {any} */ (child));
  const send = (/** @type {object} */ x) => child.stdout.write(JSON.stringify(x) + '\n');
  const ready = (rate = 24000) =>
    send({ type: 'ready', model: { sample_rate: rate }, protocol: 4 });
  const result = () => {
    send({ type: 'progress' });
    send({ type: 'chunk', pcm: 'AQI=' });
    send({ type: 'end', stop: 'complete', samples: 1 });
  };
  return { child, send, ready, result };
}
afterEach(() => {
  stopEnglish();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

test('reuses ref34, passes text only through stdin, changes retry seed and closes idle worker', async () => {
  vi.useFakeTimers();
  const { child, ready, result } = stub();
  const text = 'hello "Shino"\nthere';
  const first = englishTake(config, text, false, undefined, () => true);
  expect(spawn).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(vi.mocked(spawn).mock.calls)).not.toContain('Shino');
  ready();
  expect(JSON.parse(child.stdin.read())).toMatchObject({ text, seed: 13 });
  result();
  await expect(first).resolves.toEqual({ pcm: Buffer.from([1, 2]), rate: 24000 });
  const second = englishTake(config, 'again', false, 7, () => true);
  expect(JSON.parse(child.stdin.read()).seed).toBe(7);
  result();
  await second;
  expect(spawn).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(60001);
  expect(child.kill).toHaveBeenCalledOnce();
});
test('switching to Drama cancels old audio and repeats the whisper instruction', async () => {
  const before = stub(true);
  const first = englishTake(config, 'old', false, undefined, () => true);
  const next = stub();
  const second = englishTake(config, 'rest', true, undefined, () => true);
  await expect(first).rejects.toThrow('cancelled');
  expect(before.child.kill).toHaveBeenCalledOnce();
  expect(spawn).toHaveBeenCalledTimes(1);
  before.child.emit('close', 0);
  await Promise.resolve();
  expect(spawn).toHaveBeenCalledTimes(2);
  next.ready(44100);
  expect(JSON.parse(next.child.stdin.read())).toMatchObject({
    text: '[whispers] rest',
    seed: 42,
    voice: 'echan',
  });
  next.result();
  await expect(second).resolves.toMatchObject({ rate: 44100 });
});
test.each(['stop', 'stale', 'timeout', 'superseded'])(
  'never overlaps a closing worker on %s',
  async (reason) => {
    vi.useFakeTimers();
    const old = stub(true);
    const first = englishTake(config, 'old', true, 1, () => true);
    old.ready();
    old.result();
    await first;
    let live = true;
    const switching = englishTake(config, 'replacement', false, 1, () => live);
    const rejected = expect(switching).rejects.toThrow(
      reason === 'timeout' ? /timeout/ : /cancelled/
    );
    expect(spawn).toHaveBeenCalledTimes(1);
    if (reason === 'stop') stopEnglish();
    if (reason === 'stale') live = false;
    if (reason === 'timeout') {
      await vi.advanceTimersByTimeAsync(5100);
      expect(old.child.kill).toHaveBeenCalledWith('SIGKILL');
      await rejected;
    }
    const latest =
      reason === 'superseded' ? englishTake(config, 'latest', false, 1, () => true) : null;
    const next = stub();
    old.child.emit('close', 0);
    await rejected;
    if (latest) {
      next.ready();
      next.result();
      await latest;
    }
    expect(spawn).toHaveBeenCalledTimes(latest ? 2 : 1);
  }
);
test('stops promptly when a job is interrupted', async () => {
  vi.useFakeTimers();
  const { child } = stub();
  let live = true;
  const take = englishTake(config, 'old', false, undefined, () => live);
  live = false;
  vi.advanceTimersByTime(105);
  await expect(take).rejects.toThrow('cancelled');
  expect(child.kill).toHaveBeenCalledOnce();
  await expect(englishTake(config, 'dead', false, 1, () => false)).rejects.toThrow('cancelled');
});
test('kills on timeout and allows a new request', async () => {
  vi.useFakeTimers();
  const { child } = stub();
  const take = englishTake(config, 'wait', false, undefined, () => true);
  vi.advanceTimersByTime(5001);
  await expect(take).rejects.toThrow('timeout');
  expect(child.kill).toHaveBeenCalledOnce();
  const next = stub();
  const retry = englishTake(config, 'retry', false, 13, () => true);
  next.ready();
  next.result();
  await expect(retry).resolves.toMatchObject({ rate: 24000 });
});
test.each(['spawn', 'exit', 'input', 'output', 'fatal', 'invalid', 'truncated', 'protocol', 'odd'])(
  'rejects %s errors without stale audio',
  async (kind) => {
    const { child, send, ready } = stub();
    const take = englishTake(config, 'private', false, undefined, () => true);
    if (kind === 'spawn') child.emit('error', new Error('no'));
    if (kind === 'exit') child.emit('close', 1);
    if (kind === 'input') child.stdin.emit('error', new Error('EPIPE'));
    if (kind === 'output') child.stdout.emit('error', new Error('no'));
    if (kind === 'fatal') send({ type: 'fatal', error: { code: 'model_file' } });
    if (kind === 'invalid') child.stdout.write('garbage\n');
    if (kind === 'truncated') send({ type: 'end', stop: 'complete', samples: 1 });
    if (kind === 'protocol') ready(0);
    if (kind === 'odd') {
      ready();
      send({ type: 'chunk', pcm: 'AQ==' });
    }
    await expect(take).rejects.toThrow('KittenTTS');
    expect(child.kill).toHaveBeenCalledOnce();
    child.emit('exit', 1);
  }
);
test('uses explicit interpreter, cache and whisper weights without shell parsing', () => {
  vi.stubEnv('ECHAN_KITTEN_PYTHON', '/test dir/python');
  vi.stubEnv('ECHAN_KITTEN_CACHE', '/test dir/cache');
  vi.stubEnv('ECHAN_ENGLISH_DRAMA', '/test dir/drama.gguf');
  expect(workerCommand('speech', false)).toEqual([
    '/test dir/python',
    '-I',
    '-u',
    expect.stringMatching(/kitten\.py$/),
    '/test dir/cache',
  ]);
  expect(workerCommand('speech', true)).toEqual([
    'speech',
    'worker',
    '/test dir/drama.gguf',
    '--add-voice',
    expect.stringMatching(/whisper\.voice\.gguf$/),
  ]);
});

test('only the Drama whisper worker receives the selected speech device', () => {
  expect(workerCommand('speech', true, 'gpu 0')).toEqual(
    expect.arrayContaining(['--device', 'gpu 0'])
  );
  expect(workerCommand('speech', false, 'gpu 0')).not.toContain('--device');
});
