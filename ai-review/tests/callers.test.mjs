import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const read = path => readFileSync(join(root, path), 'utf8');

const ready = 'github.event.pull_request.draft == false';
const internal = 'github.event.pull_request.head.repo.full_name == github.repository';
const baseChanged = 'github.event.changes.base';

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
const callers = [
	['the README caller', readmeCaller],
	["this repository's caller", selfCaller],
];

for (const [name, caller] of callers) {
	test(`${name} reviews again when the base branch changes, and on no other edit`, () => {
		const workflow = caller();

		assert.match(workflow, /types:\n(?: +(?:- \w+|#.*)\n)*? +- edited\n/u);
		// An edit that starts no review must not cancel one in progress.
		assert.match(
			workflow,
			/group: >-\n\s+ai-review-\$\{\{ github\.event\.pull_request\.number \}\}-\$\{\{\n\s+github\.event\.action == 'edited' && !github\.event\.changes\.base && github\.run_id \|\| 'review' \}\}\n/u,
		);
	});
}

for (const [name, caller] of [...callers, ['the reusable workflow', reusable]]) {
	test(`${name} marks only a change of base pending, without checkout or provider access`, () => {
		const workflow = caller();
		const [pending] = jobConditions(workflow);
		assert.equal(
			pending,
			`github.event.action == 'edited' && ${baseChanged} && ${ready} && ${internal}`,
		);

		const job = workflow.split('\n  pending:\n')[1].split('\n  analyze:\n')[0];
		assert.match(job, /permissions:\n {6}statuses: write\n {4}steps:/u);
		assert.doesNotMatch(job, /environment:|secrets\.|checkout|run:|with:/u);
		assert.match(job, /uses: Mikode13\/\.github\/ai-review\/pending@/u);
	});

	test(`${name} requires the write on retarget, accepts a skipped job on new commits and ignores other edits`, () => {
		const workflow = caller();
		const [, analyze, publish] = jobConditions(workflow);
		assert.match(workflow, /\n {2}analyze:\n {4}name: Analyze\n {4}needs: pending\n/u);
		// A status function overrides GitHub's implicit success() when pending was skipped.
		assert.equal(
			analyze,
			`${ready} && ${internal} && !cancelled() && (github.event.action != 'edited' || (${baseChanged} && needs.pending.result == 'success'))`,
		);
		// A failed write must still reach the publisher, even though analysis was skipped.
		assert.equal(
			publish,
			`always() && ${ready} && (github.event.action != 'edited' || ${baseChanged})`,
		);
	});
}

test('the self caller pins all three actions together and the reusable workflow uses the same pending action', () => {
	const pins = [
		...selfCaller().matchAll(/uses: Mikode13\/\.github\/ai-review\/(\w+)@([a-f0-9]{40})$/gmu),
	];
	assert.deepEqual(
		pins.map(([, action]) => action),
		['pending', 'analyze', 'publish'],
	);
	const sha = pins[0][2];
	for (const [, , pin] of pins) assert.equal(pin, sha);
	assert.ok(reusable().includes(`uses: Mikode13/.github/ai-review/pending@${sha}\n`));
});
