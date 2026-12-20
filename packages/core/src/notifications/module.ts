import { err, ok } from '@starter/lib/result';
import * as v from 'valibot';
import { notFound, type NotFound } from '../kernel/errors.ts';
import type { Instrumentation, Message, Realtime, Scope } from '../kernel/ports.ts';
import { Page, uuid, type PageRequest } from '../kernel/schemas.ts';
import type { UserId } from '../kernel/types.ts';
import { operations, type UseCase } from '../kernel/use-case.ts';

export interface Notification {
	readonly id: string;
	readonly userId: UserId;
	readonly type: string;
	readonly data: Record<string, unknown>;
}

export interface NotificationStore {
	/** Records the notification unless this message was already handled. True when it was new. */
	addOnce(messageId: string, notification: Notification, scope: Scope): Promise<boolean>;
	page(
		userId: UserId,
		request: PageRequest,
		scope: Scope,
	): Promise<(Notification & { read: boolean })[]>;
	markRead(userId: UserId, id: string, scope: Scope): Promise<boolean>;
}

export interface NotificationsDeps {
	readonly store: NotificationStore;
	readonly realtime: Realtime;
	readonly instrumentation: Instrumentation;
}

export type NotificationsModule = ReturnType<typeof createNotificationsModule>;

export const MarkRead = v.strictObject({ notificationId: uuid });

export function createNotificationsModule({ store, realtime, instrumentation }: NotificationsDeps) {
	const { guarded } = operations('notifications', instrumentation);

	const list: UseCase<PageRequest, (Notification & { read: boolean })[]> = async (
		request,
		context,
	) => ok(await store.page(context.userId, request, context));

	const markRead: UseCase<v.InferOutput<typeof MarkRead>, void, NotFound> = async (
		input,
		context,
	) =>
		(await store.markRead(context.userId, input.notificationId, context))
			? ok(undefined)
			: err(notFound('notification'));

	return {
		list: guarded('list', 'notifications:read', Page, list),
		markRead: guarded('markRead', 'notifications:read', MarkRead, markRead),
		/** Any event that names an `ownerId` notifies that user, so new features need no change here. */
		async consume(message: Message): Promise<void> {
			const ownerId = message.payload['ownerId'];
			if (typeof ownerId !== 'string') return;
			const notification = {
				id: message.id,
				userId: ownerId as UserId,
				type: message.type,
				data: message.payload,
			};
			if (await store.addOnce(message.id, notification, { tenantId: message.tenantId })) {
				await realtime.publish(notification.userId, notification);
			}
		},
	};
}
