import { err, ok } from '@starter/lib/result';
import * as v from 'valibot';
import { invalid, notFound, type Invalid, type NotFound } from '../kernel/errors.ts';
import type { Instrumentation, Scope } from '../kernel/ports.ts';
import { uuid } from '../kernel/schemas.ts';
import { operations, type UseCase } from '../kernel/use-case.ts';

export interface FileRecord {
	readonly id: string;
	readonly name: string;
	readonly contentType: string;
	readonly size: number;
}

export interface FileStore {
	add(file: FileRecord, scope: Scope): Promise<void>;
	find(id: string, scope: Scope): Promise<FileRecord | undefined>;
}

export interface BlobStore {
	put(key: string, bytes: Uint8Array): Promise<void>;
	get(key: string): Promise<Uint8Array<ArrayBuffer>>;
	delete(key: string): Promise<void>;
}

// The declared type must match what the bytes actually are: a client's word is not enough.
const SIGNATURES: Record<string, (bytes: Uint8Array) => boolean> = {
	'image/png': (b) => [0x89, 0x50, 0x4e, 0x47].every((byte, i) => b[i] === byte),
	'image/jpeg': (b) => [0xff, 0xd8, 0xff].every((byte, i) => b[i] === byte),
	'application/pdf': (b) => [0x25, 0x50, 0x44, 0x46].every((byte, i) => b[i] === byte),
	'text/plain': (b) => !b.includes(0),
};

export const Upload = v.strictObject({
	name: v.pipe(
		v.string(),
		v.trim(),
		v.nonEmpty(),
		v.maxLength(200),
		v.regex(/^[^/\\\p{Cc}"]+$/u, 'Not a file name.'),
	),
	contentType: v.string(),
	bytes: v.pipe(
		v.instance(Uint8Array),
		v.check((b) => b.length > 0, 'The file is empty.'),
	),
});
export const Download = v.strictObject({ fileId: uuid });

export interface FilesDeps {
	readonly store: FileStore;
	readonly blobs: BlobStore;
	readonly newId: () => string;
	readonly instrumentation: Instrumentation;
}

export type FilesModule = ReturnType<typeof createFilesModule>;

/** The key is built from ids we made, never from the client's file name. */
const key = (scope: Scope, id: string) => `${scope.tenantId}/${id}`;

export function createFilesModule({ store, blobs, newId, instrumentation }: FilesDeps) {
	const { guarded } = operations('files', instrumentation);

	const upload: UseCase<v.InferOutput<typeof Upload>, FileRecord, Invalid> = async (
		{ name, contentType, bytes },
		context,
	) => {
		if (!SIGNATURES[contentType]?.(bytes)) {
			return err(
				invalid(
					'contentType',
					`Allowed and matching the content: ${Object.keys(SIGNATURES).join(', ')}.`,
				),
			);
		}
		const file = { id: newId(), name, contentType, size: bytes.length };
		await blobs.put(key(context, file.id), bytes);
		try {
			await store.add(file, context);
		} catch (error) {
			await blobs.delete(key(context, file.id));
			throw error;
		}
		return ok(file);
	};

	const download: UseCase<
		v.InferOutput<typeof Download>,
		FileRecord & { bytes: Uint8Array<ArrayBuffer> },
		NotFound
	> = async (input, context) => {
		const file = await store.find(input.fileId, context);
		return file
			? ok({ ...file, bytes: await blobs.get(key(context, file.id)) })
			: err(notFound('file'));
	};

	return {
		upload: guarded('upload', 'files:write', Upload, upload),
		download: guarded('download', 'files:write', Download, download),
	};
}
