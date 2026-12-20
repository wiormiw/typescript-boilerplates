import type { Module, SpecMap } from '@inferdi/inferdi';
import type { PasswordHasher } from '@starter/core';
import type { createApp, HttpDeps } from '@starter/http';
import type { Resource } from '@starter/lib/lifecycle';
import type { Logger } from '@starter/lib/log';
import type { Database } from '@starter/postgres';
import type { RedisClient } from '@starter/redis';
import type { Config } from './config.ts';

/** The HTTP app a runtime serves. */
export type App = ReturnType<typeof createApp>;

export interface Server {
	readonly port: number;
	/** Resolves when in-flight requests have finished. `force` cuts them off. */
	stop(force?: boolean): Promise<void>;
}

export type DatabaseResource = Resource & {
	readonly db: Database;
	/** Whether the driver's error means a rolled-back transaction that is safe to retry. */
	readonly isTransient: (error: unknown) => boolean;
};

export type RedisResource = Resource & RedisClient;

/** Everything a runtime has to supply. This type is the whole difference between Node and Bun. */
export type RuntimeParts = {
	newId: () => string;
	hasher: PasswordHasher;
	// <feature:notifications>
	upgradeWebSocket: HttpDeps['upgradeWebSocket'];
	// </feature>
	/** The address of the socket's peer; forwarded addresses are handled on top of it. */
	clientIp: HttpDeps['clientIp'];
	/** Not yet connected: the container starts it, with the startup deadline, when it is first needed. */
	openDatabase: (url: string, name: string) => DatabaseResource;
	openRedis: (url: string) => RedisResource;
	listen: (app: App, port: number) => Promise<Server>;
};

/** What a runtime may read while registering its parts. */
export type RuntimeNeeds = SpecMap<{ config: Config; logger: Logger }>;

/**
 * A runtime plugs into the container as one module. Leaving a part out, or giving it the wrong type, is a
 * compile error in that runtime's `main.ts`.
 */
export type RuntimeModule = Module<RuntimeNeeds, SpecMap<RuntimeParts>>;
