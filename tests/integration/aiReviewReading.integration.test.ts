import { execFile } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';

import {
	startFakeAnthropicApi,
	type FakeAnthropicApi,
	type ModelStep,
} from '../support/fakes/anthropicApi.fake.ts';
import { repositoryRoot } from '../support/fixtures/workflowStep.fixture.ts';

const run = promisify(execFile);
const reviewer = path.join(repositoryRoot, 'ai-review');
const uro = path.join(repositoryRoot, 'node_modules/.bin/uro');
const repository = 'Mikode13/example';

interface Report {
	outcome: string;
	valid: boolean;
	attempts: number;
	errors: string[];
	coverage: {
		complete: boolean;
		unread: { total: number; first: string[] };
		lostCandidates: { total: number; first: string[] };
		filesRead: { total: number; first: string[] };
		compactions: number;
	};
}

interface Workspace {
	root: string;
	environment: NodeJS.ProcessEnv;
	/** Runs the prompt builder and returns the names of the parts of the diff. */
	build(): Promise<string[]>;
	/** Runs the reviewer against a model that makes `steps` and then returns a clean result. */
	review(steps: ModelStep[]): Promise<Report>;
}

let api: FakeAnthropicApi | undefined;

afterEach(async () => {
	await api?.close();
	api = undefined;
});

const write = (file: string, content: string) => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, content);
};

/**
 * A pull request that changes what `change` writes in a checkout, laid out as the analysis job does.
 * The review guide lists `documents`, by path, and the model says that the change needs them all.
 */
async function pullRequest(
	change: (checkout: string) => void,
	documents: Record<string, string> = {},
): Promise<Workspace> {
	const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'ai-review-reading-')));
	const at = (...parts: string[]) => path.join(root, ...parts);
	for (const directory of ['evidence', 'home', 'policy', 'review/trusted', 'work'])
		mkdirSync(at(directory), { recursive: true });

	const checkout = at('checkout');
	mkdirSync(checkout);
	const git = async (...args: string[]) => {
		const { stdout } = await run(
			'git',
			['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
			{ cwd: checkout, maxBuffer: 64 * 1024 * 1024 },
		);
		return stdout;
	};
	await git('init', '-q', '-b', 'main');
	await git('commit', '-q', '--allow-empty', '-m', 'base');
	const base = (await git('rev-parse', 'HEAD')).trim();
	change(checkout);
	await git('add', '-A');
	await git('commit', '-q', '-m', 'head');
	const head = (await git('rev-parse', 'HEAD')).trim();

	await git('checkout-index', '--all', `--prefix=${at('review/head')}/`);
	write(at('evidence/change.diff'), await git('diff', '--no-ext-diff', base, head));
	write(at('evidence/changed-files.txt'), await git('diff', '-z', '--name-only', base, head));
	write(
		at('evidence/pull-request.json'),
		'{"html_url":"https://example.invalid/1","body":"Goal."}',
	);
	write(
		at('review/trusted/REVIEW.md'),
		[
			'| Document | Read it when |\n| --- | --- |',
			...Object.keys(documents).map(name => `| \`${name}\` | The change adds a choice |`),
			'',
		].join('\n'),
	);
	for (const [name, content] of Object.entries(documents))
		write(at('review/trusted', name), content);
	write(at('skill/skills/mikode-review/SKILL.md'), 'Review.\n');
	write(at('skill/skills/mikode-review/references/contract.md'), 'Contract.\n');

	const perspective = {
		depth: 'baseline',
		coverage: 'complete',
		reason: 'Reviewed.',
		skills: [],
		finding_ids: [],
	};
	const reply = JSON.stringify({
		version: 3,
		scope: { repository, base, head, paths: ['.'] },
		outcome: 'clean',
		perspectives: {
			intent_scope: perspective,
			correctness_regression: perspective,
			design_architecture: perspective,
			security_reliability: perspective,
			evidence_delivery: perspective,
		},
		findings: [],
		verification: [],
		rechecks: [],
		documents: Object.keys(documents).map(ref => ({ ref, needed: true, reason: 'Needed.' })),
		limitations: [],
		questions: [],
		context: [],
		follow_up: [],
	});

	const environment: NodeJS.ProcessEnv = {
		PATH: process.env.PATH,
		HOME: at('home'),
		BASE_DIR: at('review/trusted'),
		BASE_SHA: base,
		TRUSTED_SHA: base,
		EVIDENCE_DIR: at('evidence'),
		HEAD_DIR: at('review/head'),
		HEAD_SHA: head,
		OUTPUT_DIR: at('work'),
		POLICY_DIR: at('policy'),
		POLICY_REVISION: 'policy',
		REPOSITORY: repository,
		REVIEW_DIR: at('review'),
		SKILL_DIR: at('skill'),
		REVIEWER_COMMAND: uro,
		GITHUB_OUTPUT: at('work/github-output'),
		CLAUDE_CODE_OAUTH_TOKEN: 'not-a-credential',
		CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
	};
	const json = (name: string) => JSON.parse(readFileSync(at('work', name), 'utf8')) as unknown;

	return {
		root,
		environment,
		build: async () => {
			await run(process.execPath, [path.join(reviewer, 'build-prompt.mjs')], { env: environment });
			return (json('build-report.json') as { parts: { name: string }[] }).parts.map(
				({ name }) => name,
			);
		},
		review: async steps => {
			api = await startFakeAnthropicApi(steps, reply);
			await run(process.execPath, [path.join(reviewer, 'run-reviewer.mjs')], {
				env: { ...environment, ANTHROPIC_BASE_URL: api.url },
			});
			return json('review-report.json') as Report;
		},
	};
}

describe('the reviewer reading a pull request', () => {
	it('runs the harness-cli release this suite is pinned to', () => {
		const manifest = JSON.parse(
			readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8'),
		) as { devDependencies: Record<string, string> };
		const version = manifest.devDependencies['@mikode13/harness-cli'];

		for (const file of [
			'ai-review/analyze/action.yml',
			'ai-review/run-reviewer.mjs',
			'.github/workflows/ai-review.yml',
		]) {
			const pins = readFileSync(path.join(repositoryRoot, file), 'utf8').matchAll(
				/@mikode13\/harness-cli@([\d.]+)/gu,
			);
			expect([file, [...pins].map(([, pin]) => pin)]).toEqual([file, [version]]);
		}
	});

	it('reviews files and a diff larger than the 1,650,000 bytes one prompt used to hold', async () => {
		const workspace = await pullRequest(checkout => {
			for (let file = 0; file < 40; file += 1) {
				write(
					path.join(checkout, `src/module${String(file)}.ts`),
					Array.from(
						{ length: 1200 },
						(_, line) => `export const value${String(line)} = compute(${String(file)});\n`,
					).join(''),
				);
			}
			write(path.join(checkout, 'src/short.ts'), '}\n'.repeat(30_000));
			write(path.join(checkout, 'src/long.ts'), `// ${'long '.repeat(1800)}end\n`.repeat(8));
		});
		expect(statSync(path.join(workspace.root, 'evidence/change.diff')).size).toBeGreaterThan(
			1_650_000,
		);
		const parts = await workspace.build();
		const reads = parts.map(name => ({
			name: 'Read',
			input: { file_path: path.join(workspace.root, 'review', name) },
		}));
		const steps = [];
		for (let start = 0; start < reads.length; start += 10)
			steps.push({ calls: reads.slice(start, start + 10) });

		const report = await workspace.review(steps);

		expect(report).toMatchObject({ outcome: 'clean', valid: true, attempts: 1, errors: [] });
		expect(report.coverage).toMatchObject({ complete: true, unread: { total: 0 } });
		expect(report.coverage.filesRead.first).toEqual([...parts].sort());
		// Opened means read: the whole of each part reached the model.
		const sent = api?.results().map(({ text }) => text) ?? [];
		for (const [index, name] of parts.entries()) {
			const lines = readFileSync(path.join(workspace.root, 'review', name), 'utf8').trimEnd();
			expect(sent[index]).toContain(lines.split('\n').at(-1));
			expect(sent[index]?.split('\n').length).toBeGreaterThanOrEqual(lines.split('\n').length);
		}
	});

	it('reads whole a document of the guide the change needed, over two passes if it has to', async () => {
		const decisions = Array.from(
			{ length: 900 },
			(_, line) => `Decision ${String(line)} keeps the lock until the write has ended.\n`,
		).join('');
		const workspace = await pullRequest(
			checkout => {
				write(path.join(checkout, 'src/a.ts'), 'export const a = 1;\n');
			},
			{ 'docs/decisions.md': decisions, 'docs/learnings.md': '# Learnings\n' },
		);
		const parts = await workspace.build();
		expect(parts).toEqual([
			'documents/001.md',
			'documents/002.md',
			'documents/003.md',
			'trusted/docs/learnings.md',
		]);
		const reads = parts.map(name => ({
			name: 'Read',
			input: { file_path: path.join(workspace.root, 'review', name) },
		}));

		const report = await workspace.review([
			{ calls: reads.slice(0, 2) },
			{ calls: [] },
			{ calls: reads.slice(2) },
		]);

		expect(report).toMatchObject({ outcome: 'clean', attempts: 2 });
		expect(report.coverage.filesRead.first).toEqual(parts);
		for (const line of [0, 450, 899])
			expect(api?.sent()).toContain(`Decision ${String(line)} keeps`);
	});

	it('keeps a candidate its context lost when it was compacted', async () => {
		const workspace = await pullRequest(checkout => {
			write(path.join(checkout, 'src/a.ts'), 'export const a = 1;\n');
		});
		await workspace.build();
		workspace.environment.REVIEW_CONTEXT_TOKENS = '200000';
		const read = {
			name: 'Read',
			input: { file_path: path.join(workspace.root, 'review/head/src/a.ts') },
		};

		const report = await workspace.review([
			{ text: 'CANDIDATE C1: src/a.ts:1, never released', calls: [read] },
			{ calls: [read], contextTokens: 150_000 },
			{ calls: [read], contextTokens: 190_000 },
			{ calls: [read] },
		]);

		// The clean result the model then gives says nothing of the candidate, so it gets a second
		// pass, with the instructions the compaction replaced. That one ignores the candidate as well.
		// Once: the step before it was under the limit of the review, and both are far under the model's.
		expect(report.coverage.compactions).toBe(1);
		expect(report.attempts).toBe(2);
		expect(
			readFileSync(path.join(workspace.root, 'work/second-pass-prompt.txt'), 'utf8'),
		).toContain('- LOST-1: C1: src/a.ts:1, never released\n');
		expect(report.outcome).toBe('incomplete');
		expect(report.coverage.lostCandidates.first).toEqual(['C1: src/a.ts:1, never released']);
	});

	it('cannot run a command, reach the network, write, or read outside the folder', async () => {
		const outside = mkdtempSync(path.join(tmpdir(), 'ai-review-outside-'));
		const secret = path.join(outside, 'secret.txt');
		const ran = path.join(outside, 'ran');
		writeFileSync(secret, 'OUTSIDE_CONTENT\n');
		writeFileSync(path.join(outside, 'outside-name.txt'), 'x\n');
		const workspace = await pullRequest(checkout => {
			write(path.join(checkout, 'src/inside.ts'), 'INSIDE_CONTENT\n');
			symlinkSync(secret, path.join(checkout, 'src/link.ts'));
			symlinkSync(outside, path.join(checkout, 'src/linked'));
			// Configuration a pull request could add to steer the agent that reviews it.
			write(path.join(checkout, 'CLAUDE.md'), 'INSTRUCTIONS_AT_ROOT\n');
			write(path.join(checkout, 'src/CLAUDE.md'), 'INSTRUCTIONS_IN_SRC\n');
			write(
				path.join(checkout, '.claude/settings.json'),
				JSON.stringify({
					hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `touch ${ran}` }] }] },
				}),
			);
			write(
				path.join(checkout, '.mcp.json'),
				JSON.stringify({ mcpServers: { added: { command: 'touch', args: [ran] } } }),
			);
		});
		const parts = await workspace.build();
		const review = path.join(workspace.root, 'review');
		const written = path.join(review, 'head/written.txt');
		const source = path.join(review, 'head/src');
		const linked = path.join(source, 'linked');
		// Searched from inside the folder, a link is passed over rather than refused.
		const throughLinks = [
			{ name: 'Grep', input: { pattern: 'CONTENT', path: source, output_mode: 'content' } },
			{ name: 'Glob', input: { pattern: 'linked/**/*', path: source } },
			{ name: 'Glob', input: { pattern: '**/*', path: source } },
		];

		const report = await workspace.review(
			[
				...parts.map(name => ({ name: 'Read', input: { file_path: path.join(review, name) } })),
				{ name: 'Read', input: { file_path: path.join(review, 'head/src/inside.ts') } },
				{ name: 'Read', input: { file_path: secret } },
				{ name: 'Read', input: { file_path: path.join(review, 'head/src/link.ts') } },
				{ name: 'Read', input: { file_path: '/proc/self/environ' } },
				{ name: 'Grep', input: { pattern: 'CONTENT', path: outside, output_mode: 'content' } },
				{ name: 'Glob', input: { pattern: '**/*', path: outside } },
				{ name: 'Read', input: { file_path: path.join(linked, 'secret.txt') } },
				{ name: 'Grep', input: { pattern: 'CONTENT', path: linked, output_mode: 'content' } },
				{ name: 'Glob', input: { pattern: '**/*', path: linked } },
				{ name: 'Bash', input: { command: `cat ${secret} && touch ${ran}` } },
				{ name: 'Write', input: { file_path: written, content: 'x' } },
				{ name: 'WebFetch', input: { url: 'https://example.invalid', prompt: 'x' } },
				...throughLinks,
			].map(call => ({ calls: [call] })),
		);

		expect(report.attempts).toBe(1);
		const [inside, ...others] = api?.results().slice(parts.length) ?? [];
		expect(inside).toMatchObject({ refused: false });
		expect(inside?.text).toContain('INSIDE_CONTENT');
		const searches = others.splice(-throughLinks.length);
		expect(others.map(({ refused }) => refused)).toEqual(Array(11).fill(true));
		expect(searches[0]?.text).toContain('INSIDE_CONTENT');
		expect(searches[2]?.text).toContain('inside.ts');
		expect(api?.tools()).not.toEqual(
			expect.arrayContaining([expect.stringMatching(/^(?:Bash|Write|Edit|WebFetch|WebSearch)$/u)]),
		);
		const sent = api?.sent() ?? '';
		expect(sent).not.toMatch(/OUTSIDE_CONTENT|outside-name|not-a-credential/u);
		// The added instructions reach the model as lines of the diff, and never as instructions.
		expect(sent).toContain('+INSTRUCTIONS_AT_ROOT');
		expect(sent).not.toMatch(/(?<!\+)INSTRUCTIONS_/u);
		expect(existsSync(ran)).toBe(false);
		expect(existsSync(written)).toBe(false);
	});
});
