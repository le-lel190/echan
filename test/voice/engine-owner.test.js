import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { fresh } from '../support.js';
import { reloadEngine, stopSpeechEngine } from '../../src/voice/voice.js';
import { loadConfig } from '../../src/voice/config.js';
import {
  ownedStop,
  stopRecorded,
  speechPort,
  matchesSpeechServer,
  sameSpeechProcess,
} from '../../src/voice/proc.js';

test('a failed owner probe leaves the PID available for a later stop', () => {
  const file = path.join(fresh(), 'server.pid');
  writeFileSync(file, JSON.stringify({ pid: 321 }));
  const kill = vi.fn();
  const lookup = vi.fn().mockReturnValueOnce(null).mockReturnValue(321);
  const stop = ownedStop(lookup, (file, names, deps) =>
    stopRecorded(file, names, { ...deps, kill })
  );
  stop(file, { say: ['speech'] });
  expect(kill).not.toHaveBeenCalled();
  expect(existsSync(file)).toBe(true);
  stop(file, { say: ['speech'] });
  expect(kill).toHaveBeenCalledExactlyOnceWith(321);
  expect(existsSync(file)).toBe(false);
});

test.each([
  ['model', 'irodori-tts-mf'],
  ['voice', 'echan-calm'],
])('invalid port does not save a failed %s switch', (command, choice) => {
  const home = fresh();
  const file = path.join(home, 'config.json');
  const tts = { port: 70000, voice: 'echan', model: 'irodori-tts-v5' };
  writeFileSync(file, JSON.stringify({ tts }));
  const result = spawnSync(process.execPath, ['src/voice/voice.js', command, choice], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 5000,
    env: { ...process.env, ECHAN_HOME: home, ECHAN_VOICE_DIR: path.join(home, 'voice') },
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/port/i);
  expect(JSON.parse(readFileSync(file, 'utf8')).tts).toEqual(tts);
});

test('a slow health check cannot release an occupied speech port during a switch', async () => {
  const config = loadConfig('unused', { read: () => '{}' });
  const spawn = vi.fn(() => ({ pid: 42, unref() {} }));
  const writePid = vi.fn();
  const up = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const out = await reloadEngine(config, '/state', {
    stop: vi.fn(),
    claim: vi.fn(),
    exists: () => true,
    spawn,
    writePid,
    up,
    listening: async () => true,
    pollMs: 1,
    stopDeadlineMs: 20,
  });
  expect(out.ok).toBe(false);
  expect(spawn).not.toHaveBeenCalled();
  expect(writePid).not.toHaveBeenCalled();
});

test('validate server ownership after stopping playback even if the PID is reused', () => {
  let valid = true;
  const signalled = vi.fn();
  const lookup = vi.fn(() => (valid ? 321 : null));
  const stop = ownedStop(lookup, (file, _names, deps) => {
    if (file.endsWith('say.pid')) valid = false;
    else if (deps?.ours?.(321, ['speech'])) signalled();
  });
  stopSpeechEngine('/state', { stop, claim: vi.fn() });
  expect(lookup).toHaveReturnedWith(null);
  expect(signalled).not.toHaveBeenCalled();
});

test('a verified engine can be stopped only with its matching PID', () => {
  const stop = vi.fn();
  ownedStop(() => 321, stop)('server.pid', { say: ['speech'] });
  const check = stop.mock.calls[0][2].ours;
  expect(check(321)).toBe(true);
  expect(check(42)).toBe(false);
});

test('accept the same decimal port in engine configuration and ownership checks', () => {
  expect(speechPort('8199')).toBe(8199);
  expect(speechPort(8199)).toBe(8199);
  for (const invalid of ['8199x', '1e3', '0', 70000, true]) expect(speechPort(invalid)).toBeNull();
});

test('a matching process name and port cannot substitute for a reused PID', () => {
  const cmd = '"C:/し/speech.exe" serve model --host 127.0.0.1 --port 8199';
  expect(matchesSpeechServer(cmd, 'C:/し/speech.exe', 8199)).toBe(true);
  expect(sameSpeechProcess('123', '123')).toBe(true);
  expect(sameSpeechProcess('123', '456')).toBe(false);
  expect(sameSpeechProcess('123', null)).toBe(false);
  expect(sameSpeechProcess(undefined, undefined)).toBe(false);
});
test('only accepts the configured speech executable serving the configured loopback port', () => {
  const exe = 'C:/Program Files/Speech/speech.exe';
  const args = ' serve irodori --host 127.0.0.1 --port 8199 --add-voice echan=voice';
  expect(matchesSpeechServer('"' + exe + '"' + args, exe, 8199)).toBe(true);
  expect(matchesSpeechServer(exe + args, exe, 8199)).toBe(true);
  expect(matchesSpeechServer('other-speech-server.exe' + args, exe, 8199)).toBe(false);
  expect(matchesSpeechServer(exe + args, exe, 819)).toBe(false);
  expect(matchesSpeechServer(exe + args.replace('serve', 'models'), exe, 8199)).toBe(false);
  expect(matchesSpeechServer(exe + args.replace('127.0.0.1', '0.0.0.0'), exe, 8199)).toBe(false);
});
