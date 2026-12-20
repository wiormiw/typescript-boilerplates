/** Expected failures, as data. Each use case names exactly the ones it can return. */
export type Invalid = { readonly kind: 'invalid'; readonly fields: Record<string, string[]> };
export type Unauthorized = { readonly kind: 'unauthorized'; readonly code: string };
export type Forbidden = { readonly kind: 'forbidden'; readonly code: string };
export type NotFound = { readonly kind: 'not_found'; readonly resource: string };
export type Conflict = { readonly kind: 'conflict'; readonly code: string };
export type RateLimited = { readonly kind: 'rate_limited'; readonly retryAfterS: number };

export type DomainError = Invalid | Unauthorized | Forbidden | NotFound | Conflict | RateLimited;

export const invalid = (field: string, message: string): Invalid => ({
	kind: 'invalid',
	fields: { [field]: [message] },
});
export const unauthorized = (code: string): Unauthorized => ({ kind: 'unauthorized', code });
export const forbidden = (code: string): Forbidden => ({ kind: 'forbidden', code });
export const notFound = (resource: string): NotFound => ({ kind: 'not_found', resource });
export const conflict = (code: string): Conflict => ({ kind: 'conflict', code });
export const rateLimited = (retryAfterS: number): RateLimited => ({
	kind: 'rate_limited',
	retryAfterS,
});
