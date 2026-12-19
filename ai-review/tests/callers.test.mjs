import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const read = path => readFileSync(join(root, path), 'utf8');

// What starts a review: anything but an edit, and an edit only when it changes the base branch.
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

for (const [name, caller] of [
	['the README caller', readmeCaller],
	["this repository's caller", () => read('.github/workflows/ai-review-self.yml')],
]) {
	test(`${name} reviews again when the base branch changes, and on no other edit`, () => {
		const workflow = caller();

		assert.match(workflow, /types:\n(?: +(?:- \w+|#.*)\n)*? +- edited\n/u);
		const conditions = jobConditions(workflow);
		assert.equal(conditions.length, 2, 'the analysis and the publication jobs');
		for (const condition of conditions) assert.ok(condition.includes(startsReview), condition);
		// An edit that starts no review must not cancel one in progress.
		assert.match(
			workflow,
			/group: >-\n\s+ai-review-\$\{\{ github\.event\.pull_request\.number \}\}-\$\{\{\n\s+github\.event\.action == 'edited' && !github\.event\.changes\.base && github\.run_id \|\| 'review' \}\}\n/u,
		);
	});
}

test('the reusable workflow runs neither job for an edit that keeps the base branch', () => {
	const conditions = jobConditions(read('.github/workflows/ai-review.yml')).filter(condition =>
		condition.includes('draft == false'),
	);

	assert.equal(conditions.length, 2);
	for (const condition of conditions) assert.ok(condition.includes(startsReview), condition);
});
