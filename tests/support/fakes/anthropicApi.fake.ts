import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ToolCall {
	name: string;
	input: Record<string, unknown>;
}

/**
 * One answer of the model: what it says, the calls it makes at once, and how full its context is.
 * With no calls and no text it is the final reply of a turn, and the next step starts another.
 */
export interface ModelStep {
	text?: string;
	calls: ToolCall[];
	/** Reported as the size of the context; one near the model's window makes the agent compact it. */
	contextTokens?: number;
}

interface ContentBlock {
	type: string;
	tool_use_id?: string;
	is_error?: boolean;
	content?: string | { text?: string }[];
}

interface MessagesRequest {
	model: string;
	tools?: { name: string }[];
	messages: { content: string | ContentBlock[] }[];
}

export interface FakeAnthropicApi {
	url: string;
	/** The names of the tools the agent offered the model. */
	tools(): string[];
	/** The result of every call, in the order the calls were scripted. */
	results(): { refused: boolean; text: string }[];
	/** Everything the agent sent to the model. */
	sent(): string;
	close(): Promise<void>;
}

/**
 * A stand-in for the provider's API, so the real Claude Code runs with no network and no
 * credential. It plays a model that takes one of `steps` a request and then answers with `reply`,
 * and that sums the conversation up when it is asked to. It counts a token for each byte, the most
 * any text can take, so a file it returns whole is returned whole whatever it holds.
 */
export async function startFakeAnthropicApi(
	steps: readonly ModelStep[],
	reply: string,
): Promise<FakeAnthropicApi> {
	const requests: MessagesRequest[] = [];
	const ids: string[] = [];
	let taken = 0;

	const server = createServer((request, response) => {
		let body = '';
		request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
		request.on('end', () => {
			if (!request.url?.startsWith('/v1/messages') || request.url.includes('count_tokens')) {
				response.writeHead(200, { 'content-type': 'application/json' });
				response.end(JSON.stringify({ input_tokens: Buffer.byteLength(body) }));
				return;
			}
			const message = JSON.parse(body) as MessagesRequest;
			// Claude Code also makes small requests of its own, which offer no tools.
			const isAgent = message.tools?.some(({ name }) => name === 'Read') ?? false;
			const isSummary = /create a detailed summary/iu.test(JSON.stringify(message.messages.at(-1)));
			const step = isAgent && !isSummary ? steps[taken++] : undefined;
			const { calls = [], contextTokens = 10 } = step ?? {};
			const text = isSummary ? '<summary>What was read.</summary>' : (step?.text ?? reply);
			if (isAgent) requests.push(message);

			const turn = String(requests.length);
			const send = (type: string, data: object) =>
				response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
			response.writeHead(200, { 'content-type': 'text/event-stream' });
			send('message_start', {
				message: {
					id: `message_${turn}`,
					type: 'message',
					role: 'assistant',
					model: message.model,
					content: [],
					stop_reason: null,
					stop_sequence: null,
					usage: { input_tokens: contextTokens, output_tokens: 1 },
				},
			});
			const says = calls.length === 0 || step?.text !== undefined;
			if (says) {
				send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
				send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
				send('content_block_stop', { index: 0 });
			}
			for (const [position, { name, input }] of calls.entries()) {
				const index = position + (says ? 1 : 0);
				const id = `toolu_${turn}_${String(index)}`;
				ids.push(id);
				send('content_block_start', {
					index,
					content_block: { type: 'tool_use', id, name, input: {} },
				});
				send('content_block_delta', {
					index,
					delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
				});
				send('content_block_stop', { index });
			}
			send('message_delta', {
				delta: { stop_reason: calls.length > 0 ? 'tool_use' : 'end_turn', stop_sequence: null },
				usage: { output_tokens: 1 },
			});
			send('message_stop', {});
			response.end();
		});
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));

	return {
		url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
		tools: () => requests[0]?.tools?.map(({ name }) => name) ?? [],
		results: () =>
			(requests.at(-1)?.messages ?? [])
				.flatMap(({ content }) => (typeof content === 'string' ? [] : content))
				.filter(({ type }) => type === 'tool_result')
				// Calls made at once come back in the order they finish.
				.sort((a, b) => ids.indexOf(a.tool_use_id ?? '') - ids.indexOf(b.tool_use_id ?? ''))
				.map(({ is_error, content = '' }) => ({
					refused: is_error === true,
					text:
						typeof content === 'string' ? content : content.map(({ text = '' }) => text).join('\n'),
				})),
		sent: () => JSON.stringify(requests),
		close: () =>
			new Promise(resolve => {
				server.close(() => {
					resolve();
				});
				server.closeAllConnections();
			}),
	};
}
