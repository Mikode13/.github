import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const read = path => readFileSync(join(root, path), 'utf8');

const ready = 'github.event.pull_request.draft == false';
const internal = 'github.event.pull_request.head.repo.full_name == github.repository';
const startsReview = "(github.event.action != 'edited' || github.event.changes.base)";

/** The caller in the README's setup, as a consumer copies it. */
const readmeCaller = () => {
	const setup = read('README.md').split('### Caller setup')[1];
	return /```yaml\n([\s\S]*?)```/u.exec(setup)?.[1] ?? '';
};

/** The `if:` of each job, joined onto one line. */
const jobConditions = workflow =>
	[...workflow.matchAll(/\n {4}if: (?:>-\n((?: {6}.*\n)+)|(.*)\n)/gu)].map(([, folded, inline]) =>
		(folded ?? inline).replace(/\s+/gu, ' ').trim(),
	);

const selfCaller = () => read('.github/workflows/ai-review-self.yml');
const reusable = () => read('.github/workflows/ai-review.yml');
const pendingJob = workflow => workflow.split('\n  pending:\n')[1].split(/\n {2}(?=\S)/u)[0];
const callers = [
	['the README caller', readmeCaller],
	["this repository's caller", selfCaller],
];

for (const [name, caller] of callers) {
	test(`${name} delegates the pending write to the shared action`, () => {
		const job = pendingJob(caller());
		assert.doesNotMatch(job, /run:/u);
		assert.match(job, /uses: Mikode13\/\.github\/ai-review\/pending@/u);
	});

	test(`${name} starts a fresh review when a retargeted draft is marked ready and on new commits`, () => {
		const workflow = caller();

		// A base change while in draft starts no review. The next event has no changes.base.
		const types = workflow.split('    types:\n')[1].split('\n\n')[0];
		assert.deepEqual(
			[...types.matchAll(/^ +- (\w+)$/gmu)].map(([, event]) => event),
			['opened', 'reopened', 'ready_for_review', 'synchronize', 'edited'],
		);
		// An edit that starts no review must not cancel one in progress.
		assert.match(
			workflow,
			/group: >-\n\s+ai-review-\$\{\{ github\.event\.pull_request\.number \}\}-\$\{\{\n\s+github\.event\.action == 'edited' && !github\.event\.changes\.base && github\.run_id \|\| 'review' \}\}\n/u,
		);
	});
}

for (const [name, caller] of [...callers, ['the reusable workflow', reusable]]) {
	test(`${name} marks every eligible review pending without checkout or provider access`, () => {
		const job = pendingJob(caller());
		assert.match(job, /permissions:\n {6}statuses: write\n {4}steps:/u);
		assert.doesNotMatch(job, /environment:|secrets\.|checkout|with:|continue-on-error:/u);
	});

	test(`${name} requires a successful pending write and checks the repository again before analysis`, () => {
		const workflow = caller();
		// With no status override, a failed or skipped dependency skips analysis.
		assert.match(workflow, /\n {2}analyze:\n {4}name: Analyze\n {4}needs: pending\n/u);
		assert.deepEqual(jobConditions(workflow), [
			`${ready} && ${internal} && ${startsReview}`,
			internal,
			// Publish even when the write failed, but leave drafts and metadata edits alone.
			`always() && ${ready} && ${startsReview}`,
		]);
	});
}

test('the reusable workflow embeds the pending action steps at its own revision', () => {
	const job = pendingJob(reusable());
	assert.doesNotMatch(job, /\buses:/u);
	const steps = job.split('\n    steps:\n')[1].trimEnd().replace(/^ {2}/gmu, '');
	const action = read('ai-review/pending/action.yml').split('\n  steps:\n')[1].trimEnd();
	assert.equal(steps, action);
});

test('the self caller pins all three actions together', () => {
	const pins = [
		...selfCaller().matchAll(/uses: Mikode13\/\.github\/ai-review\/(\w+)@([a-f0-9]{40})$/gmu),
	];
	assert.deepEqual(
		pins.map(([, action]) => action),
		['pending', 'analyze', 'publish'],
	);
	const sha = pins[0][2];
	for (const [, , pin] of pins) assert.equal(pin, sha);
});
