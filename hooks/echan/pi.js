// Pi loads this extension in process. Reuse the standalone hook's switches, transport and
// prompt reminder, but never write hook JSON to Pi's terminal or pass along tool data.
import { Readable } from 'node:stream';
import { main } from './hook.js';

/** @param {{on:(name:string, handler:(event:any, ctx:any)=>unknown)=>void}} pi
 * @param {typeof main} [hook] */
export function registerPi(pi, hook = main) {
  let reply = '';
  let progress = '';

  /** @param {string} event @param {Record<string,unknown>} payload */
  async function send(event, payload) {
    let context = '';
    try {
      await hook({
        argv: ['--harness', 'pi', '--event', event],
        env: process.env,
        stdin: Readable.from([JSON.stringify(payload)]),
        write: (text) => {
          context = JSON.parse(text).hookSpecificOutput.additionalContext;
        },
      });
    } catch {
      // An unavailable companion must not interrupt a turn.
    }
    return context;
  }

  pi.on('before_agent_start', async (event) => {
    const reminder = await send('prompt', {});
    if (reminder) return { systemPrompt: `${event.systemPrompt}\n\n${reminder}` };
  });
  const reset = () => {
    reply = progress = '';
  };
  pi.on('session_shutdown', reset);
  for (const name of ['session_start', 'agent_start']) {
    pi.on(name, async (_, ctx) => {
      reset();
      // The existing working cue also starts the avatar when enabled.
      await send('pre_tool', { session_id: ctx.sessionManager.getSessionId() });
    });
  }
  pi.on('message_end', ({ message }) => {
    if (message.role !== 'assistant') return;
    reset();
    if (message.stopReason === 'aborted' || message.stopReason === 'error') return;
    const parts = [];
    for (const block of message.content) {
      if (block.type === 'text') parts.push(block.text);
    }
    const text = parts.join('\n').trim();
    if (message.stopReason === 'toolUse') progress = text;
    else reply = text;
  });
  pi.on('tool_execution_start', async ({ toolName }, ctx) => {
    await send('pre_tool', { session_id: ctx.sessionManager.getSessionId(), tool_name: toolName });
  });
  pi.on('tool_execution_end', async ({ toolName, isError }, ctx) => {
    const note = progress;
    progress = '';
    await send('post_tool', {
      session_id: ctx.sessionManager.getSessionId(),
      tool_name: toolName,
      tool_response: { is_error: isError },
      ...(note && { last_assistant_message: note }),
    });
  });
  // agent_end can precede a retry or queued follow-up. Speak only once Pi is idle.
  pi.on('agent_settled', async ({ aborted }, ctx) => {
    const text = aborted ? '' : reply;
    reset();
    await send('stop', {
      session_id: ctx.sessionManager.getSessionId(),
      last_assistant_message: text,
    });
  });
}

export default registerPi;
