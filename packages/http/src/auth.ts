import type { RequestContext } from '@starter/core';

export type Identity = Pick<RequestContext, 'userId' | 'tenantId' | 'role'>;
/** Who is calling, from the `Authorization` header: the session token the auth library issued. */
export type Authenticate = (authorization: string | undefined) => Promise<Identity | undefined>;
