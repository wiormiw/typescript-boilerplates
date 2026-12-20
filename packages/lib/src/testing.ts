// Test helpers. Only tests import this.
import { pino } from 'pino';
import type { Logger } from './log.ts';
import type { Result } from './result.ts';

export interface CapturedLogger {
	logger: Logger;
	lines: Record<string, unknown>[];
}

/** A real logger at `trace` level whose lines are parsed into `lines`. */
export function captureLogger(): CapturedLogger {
	const lines: Record<string, unknown>[] = [];
	const logger = pino(
		{ level: 'trace' },
		{ write: (line: string) => void lines.push(JSON.parse(line) as Record<string, unknown>) },
	);
	return { logger, lines };
}

/** The value of a Result that must have succeeded. */
export function expectOk<T>(result: Result<T, unknown>): T {
	if (result.ok) return result.value;
	throw new Error(`expected ok, got ${String(result.error)}`);
}

/** The error of a Result that must have failed. */
export function expectErr<E>(result: Result<unknown, E>): unknown {
	if (!result.ok) return result.error;
	throw new Error('expected an error');
}

/** True only when A and B are the same type, not merely assignable either way. */
export type Equal<A, B> =
	(<X>() => X extends A ? 1 : 2) extends <X>() => X extends B ? 1 : 2 ? true : false;

/** Compiles only when `value` is a T. */
export const expectType = <T>(value: T): T => value;

/** Compiles only when T is `true`. */
export const assertTrue = <_T extends true>(): void => {};
