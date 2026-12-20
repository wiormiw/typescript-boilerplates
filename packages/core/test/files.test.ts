import { describe, expect, it } from 'vitest';
import { createFilesModule, type RequestContext } from '../src/index.ts';

const context = { tenantId: 't1', userId: 'u1', role: 'member' } as unknown as RequestContext;
const instrumentation = {
	logger: { info() {}, warn() {}, error() {} },
	span: <T>(_: string, work: () => Promise<T>) => work(),
} as never;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function setup() {
	const blobs = new Map<string, Uint8Array>();
	const files = createFilesModule({
		store: { add: async () => {}, find: async () => undefined },
		blobs: {
			put: async (key, bytes) => void blobs.set(key, bytes),
			get: async (key) => blobs.get(key) as Uint8Array<ArrayBuffer>,
			delete: async (key) => void blobs.delete(key),
		},
		newId: () => 'f1',
		instrumentation,
	});
	return { files, blobs };
}

describe('upload', () => {
	it.each([
		['a declared type the bytes do not match', 'image/png', new Uint8Array([0xff, 0xd8, 0xff, 0])],
		['a type that is not allowed', 'text/html', new TextEncoder().encode('<script>')],
		['text with a NUL byte', 'text/plain', new Uint8Array([0x41, 0, 0x42])],
	])('refuses %s, and stores nothing', async (_, contentType, bytes) => {
		const { files, blobs } = setup();
		const result = await files.upload({ name: 'a', contentType, bytes }, context);
		expect(result).toMatchObject({ ok: false, error: { kind: 'invalid' } });
		expect(blobs.size).toBe(0);
	});

	it.each(['../etc/passwd', 'a/b.png', 'a\\b.png', 'quote".png'])(
		'refuses the file name %j',
		async (name) => {
			const { files } = setup();
			expect(
				await files.upload({ name, contentType: 'image/png', bytes: PNG }, context),
			).toMatchObject({
				ok: false,
				error: { kind: 'invalid' },
			});
		},
	);

	it('stores under a key made of ids, never the client name', async () => {
		const { files, blobs } = setup();
		const result = await files.upload(
			{ name: 'photo.png', contentType: 'image/png', bytes: PNG },
			context,
		);
		expect(result).toMatchObject({ ok: true, value: { id: 'f1', size: PNG.length } });
		expect([...blobs.keys()]).toEqual(['t1/f1']);
	});
});
