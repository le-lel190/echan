import { test, expect } from 'vitest';
import { matchesSpeechServer, sameSpeechProcess } from '../../src/voice/proc.js';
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
