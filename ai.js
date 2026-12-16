// The one place the server talks to Claude. Half Right (sure-ai.js) and the nom de plume bot (plume-bot.js) use it.
// It is on only when the server has an ANTHROPIC_API_KEY. Any failure (slow, down, over the daily cap) returns null,
// and the caller carries on without it. Callers never send players' names.
const Anthropic = require('@anthropic-ai/sdk');

const MODEL = 'claude-haiku-5-5';
const TIMEOUT_MS = Number(process.env.SURE_AI_TIMEOUT_MS ?? 6000); // players are waiting
const MAX_PER_DAY = Number(process.env.SURE_AI_MAX_PER_DAY ?? 3000); // anyone can open a game, so cap the bill
const enabled = !!process.env.ANTHROPIC_API_KEY;
const client = enabled ? new Anthropic({ timeout: TIMEOUT_MS, maxRetries: 0 }) : null;

let day = '';
let calls = 0;
function underCap() {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; calls = 0; }
  return ++calls <= MAX_PER_DAY;
}

/** A JSON schema for an object with exactly these properties. */
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

/** Claude's reply as parsed JSON, or null. */
async function ask(system, input, schema, { effort = 'low' } = {}) {
  if (!enabled || !underCap()) return null;
  try {
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 3000, // includes any thinking
      system,
      output_config: { effort, format: { type: 'json_schema', schema } },
      messages: [{ role: 'user', content: JSON.stringify(input) }],
    });
    if (response.stop_reason !== 'end_turn') return null; // declined or cut off
    return JSON.parse(response.content.find((b) => b.type === 'text').text);
  } catch (e) {
    // Never log the request: it holds what players typed.
    console.error(`AI call failed: ${e instanceof Anthropic.APIError ? `${e.constructor.name} ${e.status ?? ''}` : e.name}`);
    return null;
  }
}

module.exports = { enabled, ask, object };
