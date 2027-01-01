/**
 * Reads `REVIEW.md`, the guide each repository owns for whoever reviews it, as ADR 0022 of
 * `Mikode13/engineering` defines it.
 *
 * The reviewer receives the whole text. What is taken from it here is the table of documents,
 * because the caller checks that each one a change needed was read.
 */

export const guidePath = 'REVIEW.md';
export const architecturePath = 'docs/architecture.md';

const template = 'https://github.com/Mikode13/engineering/blob/main/templates/REVIEW.template.md';

export const missingGuide =
	`The default branch has no ${guidePath}, which every review needs. Complete the template ` +
	`(${template}) and add it at the root of the repository. It applies once it is merged.`;

const cellsOf = row =>
	row
		.trim()
		.replace(/^\||(?<!\\)\|$/gu, '')
		.split(/(?<!\\)\|/u)
		.map(cell => cell.trim().replaceAll('\\|', '|'));

/** The path a cell names: in backticks, as the target of a link, or as it is. */
const pathIn = cell =>
	(/\]\(<?([^)>\s]+)>?\)/u.exec(cell)?.[1] ?? /`([^`]+)`/u.exec(cell)?.[1] ?? cell).replace(
		/^\.\//u,
		'',
	);

const isAlways = condition => /^always[.!]?$/iu.test(condition);

/**
 * The documents a guide lists, with the condition for reading each one, and what keeps the guide
 * from being followed.
 *
 * @param {string} text the content of `REVIEW.md`.
 * @param {(path: string) => boolean} isFile whether a path of the same revision is a regular file.
 * @returns {{ documents: { ref: string, condition: string, always: boolean }[], problems: string[] }}
 */
export function readGuide(text, isFile) {
	const problems = [];
	const documents = new Map();

	// `${{ ... }}` is a GitHub expression, which a guide can mention.
	const placeholder = /(?<!\$)\{\{[^}]*\}\}/u.exec(text)?.[0];
	if (placeholder) problems.push(`it still has the placeholder ${placeholder} of the template`);

	const lines = text.split(/\r?\n/u);
	const header = lines.findIndex(line => {
		const cells = cellsOf(line);
		return /^document$/iu.test(cells[0]) && /^read it when$/iu.test(cells.at(-1));
	});
	if (header === -1) {
		problems.push('it has no table whose first column is "Document" and its last "Read it when"');
	} else {
		for (const line of lines.slice(header + 2)) {
			if (!line.trim().startsWith('|')) break;
			const cells = cellsOf(line);
			const ref = pathIn(cells[0]);
			const condition = cells.length > 1 ? cells.at(-1) : '';
			if (condition === '') problems.push(`it does not say when to read ${ref}`);
			else if (documents.has(ref)) problems.push(`it lists ${ref} twice`);
			else if (!isFile(ref))
				problems.push(`it lists ${ref}, which is not a file of the repository`);
			documents.set(ref, { ref, condition, always: isAlways(condition) });
		}
	}

	// The documentation standard has it always read, so a guide that says otherwise does not count.
	if (isFile(architecturePath)) {
		documents.set(architecturePath, { ref: architecturePath, condition: 'Always', always: true });
	}
	return { documents: [...documents.values()], problems };
}
