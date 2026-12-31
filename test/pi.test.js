import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { main } from '../cli/echan.js';
import { envelope, readInput } from '../hooks/echan/hook.js';
import registerPi from '../hooks/echan/pi.js';
import { toHookInput } from '../src/daemon/events.js';
import { toolHook } from '../src/daemon/avatar.js';
import { progressOf, replyOf } from '../src/voice/hook.js';
import { captureIo, fresh } from './support.js';

it.each(['global', 'project'])(
  'installs and removes the %s Pi extension and owned skills',
  async (scope) => {
    const home = fresh();
    const cwd = fresh();
    const agent = path.join(home, 'custom agent');
    const root = scope === 'global' ? agent : path.join(cwd, '.pi');
    const { deps } = captureIo({
      home,
      cwd,
      root: path.resolve('.'),
      env: { PI_CODING_AGENT_DIR: agent },
      installFile: path.join(home, 'install.json'),
    });
    const file = path.join(root, 'extensions', 'echan.js');
    const skill = path.join(root, 'skills', 'echan', 'SKILL.md');
    /** @param {string[]} args */
    const run = (...args) => main([...args, '--scope', scope], deps);
    expect(await run('install', '--pi')).toBe(0);
    expect(readFileSync(file, 'utf8')).toContain(
      pathToFileURL(path.resolve('hooks/echan/pi.js')).href
    );
    expect(existsSync(skill)).toBe(true);
    mkdirSync(agent, { recursive: true });
    expect(await run('install')).toBe(0);
    expect(await run('uninstall', '--harness', 'pi')).toBe(0);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(skill)).toBe(false);
    writeFileSync(file, '// user extension');
    expect(await run('install', '--pi')).toBe(1);
    expect(await run('uninstall', '--pi')).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe('// user extension');
    expect(await run('install', '--pi', '--harness', 'codex')).toBe(2);
  }
);

function setup() {
  const handlers = new Map();
  /** @type {import('../src/daemon/events.js').DaemonEvent[]} */
  const events = [];
  registerPi({ on: (name, fn) => handlers.set(name, fn) }, async ({ argv, stdin, write }) => {
    if (argv.at(-1) === 'prompt') {
      write?.(JSON.stringify({ hookSpecificOutput: { additionalContext: 'Reminder' } }));
      return 'context';
    }
    const input = toHookInput(envelope(await readInput(stdin), argv));
    if (!input) throw new Error('Invalid event');
    events.push(input);
    return 'ok';
  });
  /** @param {string} name */
  const emit = (name, event = {}) =>
    handlers.get(name)(event, { sessionManager: { getSessionId: () => 'session' } });
  /** @param {string} text */
  const message = (text, stopReason = 'stop') =>
    emit('message_end', {
      message: {
        role: 'assistant',
        stopReason,
        content: [
          { type: 'thinking', thinking: 'private' },
          { type: 'text', text },
        ],
      },
    });
  return { events, emit, message };
}

it('sends only assistant text and tool status through the Pi hook envelope', async () => {
  const { events, emit, message } = setup();
  await emit('session_start');
  expect(await emit('before_agent_start', { systemPrompt: 'Base' })).toEqual({
    systemPrompt: 'Base\n\nReminder',
  });
  await emit('agent_start');
  message('Checking', 'toolUse');
  await emit('tool_execution_start', { toolName: 'bash', args: 'private' });
  await emit('tool_execution_end', { toolName: 'bash', isError: true, result: 'private' });
  expect(progressOf(events[3])?.text).toBe('Checking');
  await emit('tool_execution_end', { toolName: 'read', isError: false });
  expect(progressOf(events[4])).toBeNull();
  message('First draft');
  await emit('agent_start');
  message('Done');
  await emit('agent_settled', { aborted: false });
  expect(events.map(toolHook)).toEqual([
    'pre_tool',
    'pre_tool',
    'pre_tool',
    'post_tool_error',
    'post_tool',
    'pre_tool',
    'stop',
  ]);
  expect(events.at(-1)).toMatchObject({ session: 'session', harness: 'pi' });
  expect(replyOf(events[6])).toBe('Done');
  expect(JSON.stringify(events)).not.toMatch(/private|First draft/);
});

it('does not speak aborted, failed or previous session replies', async () => {
  const { events, emit, message } = setup();
  message('partial');
  await emit('agent_settled', { aborted: true });
  message('failed', 'error');
  await emit('agent_settled');
  message('old');
  await emit('session_shutdown');
  await emit('agent_settled');
  expect(events.map(replyOf)).toEqual(['', '', '']);
});
