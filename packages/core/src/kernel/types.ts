declare const brand: unique symbol;

/** A primitive that the compiler will not mix up with another one. */
export type Brand<T, Name extends string> = T & { readonly [brand]: Name };

export type TenantId = Brand<string, 'TenantId'>;
export type UserId = Brand<string, 'UserId'>;
