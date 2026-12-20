export const PERMISSIONS = [
	// <feature:todos>
	'todos:read',
	'todos:write',
	// </feature>
	// <feature:files>
	'files:write',
	// </feature>
	// <feature:notifications>
	'notifications:read',
	// </feature>
	'account:manage',
	'members:manage',
	// <feature:webhooks>
	'webhooks:manage',
	// </feature>
	'flags:manage',
	// <feature:billing>
	'billing:manage',
	// </feature>
	'audit:read',
	// cli:permissions
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLES = ['owner', 'member'] as const;
export type Role = (typeof ROLES)[number];

const GRANTS: Record<Role, ReadonlySet<Permission>> = {
	owner: new Set(PERMISSIONS),
	member: new Set([
		// <feature:todos>
		'todos:read',
		'todos:write',
		// </feature>
		// <feature:files>
		'files:write',
		// </feature>
		// <feature:notifications>
		'notifications:read',
		// </feature>
		'account:manage',
		// cli:member-permissions
	]),
};

export const can = (role: Role, permission: Permission): boolean => GRANTS[role].has(permission);
