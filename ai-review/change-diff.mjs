/**
 * Turns the diff of a pull request into what the reviewer reads: one entry for each changed file,
 * and, for a diff too large to go in the prompt, the parts it is read in.
 */

const isHunk = line => line.startsWith('@@ ');

/**
 * Splits a diff into the text of each changed file. Every content line of a diff starts with `+`,
 * `-`, a space or a backslash, so only git itself can start a line with `diff --git`. The split
 * looks at line feeds alone, because a multiline pattern would also take a carriage return or
 * U+2028 inside a changed line for a line start, and the change could then forge a file.
 *
 * A file whose type changes, such as one replaced by a link, has two consecutive entries with the
 * same header, a deletion and an addition, and counts once, as it does in the list of paths.
 */
export function splitDiff(diff) {
	const files = [];
	for (const text of diff.split(/(?<![^\n])(?=diff --git )/u)) {
		if (text === '') continue;
		const [header] = text.split('\n', 1);
		const last = files.at(-1);
		if (last?.header === header) last.text += text;
		else files.push({ header, text });
	}
	return files.map(({ text }) => text);
}

/** What git says about one changed file: how it changed, by how much, and whether it shows it. */
export function describeChange(text) {
	let change = 'modified';
	let binary = false;
	let added = 0;
	let deleted = 0;
	let inHunks = false;
	for (const line of text.split('\n')) {
		if (line.startsWith('diff --git ')) {
			// A second header is the other half of a type change.
			if (change !== 'modified') change = 'type changed';
			inHunks = false;
		} else if (isHunk(line)) inHunks = true;
		else if (inHunks) {
			if (line.startsWith('+')) added += 1;
			else if (line.startsWith('-')) deleted += 1;
		} else if (change === 'modified' && line.startsWith('new file mode ')) change = 'added';
		else if (change === 'modified' && line.startsWith('deleted file mode ')) change = 'deleted';
		else if (line.startsWith('rename from ')) change = 'renamed';
		else if (line.startsWith('copy from ')) change = 'copied';
		else if (line.startsWith('Binary files ')) binary = true;
	}
	return { change, binary, added, deleted };
}

/**
 * Content written as a diff writes an added file, for text git shows no diff of. The prefix keeps
 * a line of it from being read as the header of another file.
 */
export function asAddedLines(content) {
	const lines = content.replace(/\n$/u, '').split('\n');
	return `@@ -0,0 +1,${String(lines.length)} @@\n${lines.map(line => `+${line}\n`).join('')}`;
}

const bytes = text => Buffer.byteLength(text, 'utf8');

/** A line longer than a part, cut into pieces that each fit in one. */
function pieces(line, limit) {
	if (bytes(line) <= limit) return [line];
	// A UTF-16 unit takes three bytes at most, so a piece of this length always fits.
	const length = Math.floor(limit / 4);
	const cut = [];
	for (let start = 0; start < line.length; start += length)
		cut.push(line.slice(start, start + length));
	return cut;
}

/**
 * The text of one file cut at line ends into chunks of at most `limit` bytes, the first of at most
 * `room`. Each later chunk names the file and restates where in it the text goes on, so line
 * numbers can still be told.
 */
function chunksOf({ path, text }, limit, room) {
	const chunks = [];
	const name = `(${JSON.stringify(path)}, continued)\n`;
	const at = () => `@@ -${String(before)} +${String(after)} @@ (continued)\n`;
	// What a chunk starts with takes room too. A path as long as half a part is not worth a rule.
	const longest = Math.max(limit - bytes(name) - 60, Math.floor(limit / 2));
	let space = room;
	let current = '';
	let before = 0;
	let after = 0;
	let inHunks = false;
	for (const line of text.replace(/\n$/u, '').split('\n')) {
		for (const piece of pieces(`${line}\n`, longest)) {
			if (current !== '' && bytes(current) + bytes(piece) > space) {
				chunks.push(current);
				space = limit;
				current = inHunks ? name + at() : name;
			}
			current += piece;
		}
		const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line);
		if (hunk) {
			before = Number(hunk[1]);
			after = Number(hunk[2]);
			inHunks = true;
		} else if (line.startsWith('diff --git ')) inHunks = false;
		else if (inHunks) {
			if (line.startsWith('-') || line.startsWith(' ')) before += 1;
			if (line.startsWith('+') || line.startsWith(' ')) after += 1;
		}
	}
	chunks.push(current);
	return chunks;
}

/**
 * Packs the files into parts of at most `limit` bytes, in order: small diffs share a part, and a
 * large one fills what is left of one and goes on in the next. Files the review can do without
 * never share a part with one it needs, so an unread part says which kind was left.
 *
 * @param {{ path: string, text: string, required: boolean }[]} files
 * @returns {{ text: string, paths: string[], required: boolean }[]}
 */
export function packParts(files, limit) {
	const parts = [];
	for (const required of [true, false]) {
		let current = null;
		for (const file of files.filter(item => item.required === required)) {
			const left = current === null ? limit : limit - bytes(current.text);
			// A file that fits in a part is never cut, and neither is one for a small remainder.
			const cut = bytes(file.text) > limit && left > limit / 4;
			for (const text of chunksOf(file, limit, cut ? left : limit)) {
				if (current === null || bytes(current.text) + bytes(text) > limit) {
					current = { text: '', paths: [], required };
					parts.push(current);
				}
				current.text += text;
				if (!current.paths.includes(file.path)) current.paths.push(file.path);
			}
		}
	}
	return parts;
}
