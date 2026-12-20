import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { FEATURES, RUNTIMES, type Feature, type Runtime } from './features.ts';
import { enable, MANIFEST } from './enable.ts';
import { generate } from './generate.ts';
import { parseFields, scaffold } from './scaffold.ts';

const HELP = `Usage:
  pnpm cli new <directory> [--features a,b | all | none] [--runtime node|bun|both]
  pnpm cli add <name> [--fields title:text,price:int,active:bool,due:date] [--plural names]
  pnpm cli enable <feature|runtime>... [--template <path>]   turn on something left out, keeping your edits

Features: ${Object.keys(FEATURES).join(', ')}
Without options it asks.`;

const root = join(import.meta.dirname, '../..');
const { positionals, values } = parseArgs({
	allowPositionals: true,
	options: {
		features: { type: 'string' },
		runtime: { type: 'string' },
		fields: { type: 'string' },
		plural: { type: 'string' },
		template: { type: 'string' },
		help: { type: 'boolean', short: 'h' },
	},
});

// Created on first use, so a fully specified command never waits on the terminal.
let terminal: ReturnType<typeof createInterface> | undefined;
async function ask(question: string, fallback: string): Promise<string> {
	if (!process.stdin.isTTY) return fallback;
	terminal ??= createInterface({ input: process.stdin, output: process.stdout });
	return (await terminal.question(question)).trim() || fallback;
}

async function chooseFeatures(given: string | undefined): Promise<Feature[]> {
	const all = Object.keys(FEATURES) as Feature[];
	const menu = all.map((f, i) => `  ${i + 1}. ${f.padEnd(14)} ${FEATURES[f].about}`).join('\n');
	const answer =
		given ??
		(await ask(
			`Always included: sign-in (better-auth), tenancy, mail, outbox, flags, audit, telemetry.\n${menu}\nNumbers or names, comma-separated [all]: `,
			'all',
		));
	if (answer === 'all') return all;
	if (answer === 'none') return [];
	return answer.split(',').map((part) => {
		const name = all[Number(part) - 1] ?? (part.trim() as Feature);
		if (!all.includes(name)) throw new Error(`unknown feature "${part.trim()}"`);
		return name;
	});
}

async function chooseRuntimes(given: string | undefined): Promise<Runtime[]> {
	const answer = given ?? (await ask('Runtime: node, bun or both [both]: ', 'both'));
	if (answer === 'both') return Object.keys(RUNTIMES) as Runtime[];
	if (answer !== 'node' && answer !== 'bun') throw new Error(`unknown runtime "${answer}"`);
	return [answer];
}

// Generated code is laid out by the project's own formatter.
function format(directory: string) {
	try {
		execFileSync('pnpm', ['exec', 'oxfmt', 'apps', 'packages', 'tests'], {
			cwd: directory,
			stdio: 'ignore',
		});
	} catch {
		console.log('Run `pnpm install && pnpm exec oxfmt apps packages tests` to format.');
	}
}

async function main() {
	const [command, argument] = positionals;
	if (values.help || !['new', 'add', 'enable'].includes(command ?? '')) return console.log(HELP);
	if (command === 'enable') {
		const names = positionals.slice(1);
		if (names.length === 0) throw new Error(HELP);
		const done = await enable(process.cwd(), names, values.template);
		const list = (title: string, files: string[]) =>
			files.length > 0 ? `${title}:\n${files.map((f) => `  ${f}`).join('\n')}\n` : '';
		console.log(
			`${list('Added', done.added)}${list('Updated', done.updated)}${list('Merged with your changes', done.merged)}${list('CONFLICTS, fix the <<<<<<< markers', done.conflicts)}\nNext: pnpm install && pnpm db:migrate && pnpm check`,
		);
		if (done.conflicts.length > 0) process.exitCode = 1;
		return;
	}
	if (command === 'new') {
		const target = argument ?? (await ask('Directory for the new project: ', ''));
		if (!target) throw new Error(HELP);
		const selection = {
			features: await chooseFeatures(values.features),
			runtimes: await chooseRuntimes(values.runtime),
		};
		await generate(root, target, selection);
		await writeFile(
			join(target, MANIFEST),
			`${JSON.stringify({ template: root, ...selection }, null, '\t')}\n`,
		);
		console.log(
			`\nCreated ${target} with: ${[...selection.features, ...selection.runtimes].join(', ')}\n\n  cd ${target}\n  pnpm install && cp .env.example .env\n  pnpm db:up && pnpm db:migrate && pnpm check`,
		);
		return;
	}
	const name = argument ?? (await ask('Feature name, singular (e.g. product): ', ''));
	if (!name) throw new Error(HELP);
	const fields = parseFields(
		values.fields ??
			(await ask('Fields as name:type, types text|int|bool|date [name:text]: ', 'name:text')),
	);
	const written = await scaffold(root, name, fields, values.plural);
	format(root);
	console.log(`${written.map((f) => `  ${f}`).join('\n')}\n\nNext: pnpm db:migrate && pnpm check`);
}

try {
	await main();
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
} finally {
	terminal?.close();
}
