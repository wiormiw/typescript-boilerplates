import { describe, expect, it } from 'vitest';
import { strip } from './generate.ts';
import { names, parseFields } from './scaffold.ts';

const block = (condition: string) => `a\n// <feature:${condition}>\nb\n// </feature>\nc`;

describe('cli', () => {
	it.each([
		['x', ['x'], true],
		['x', [], false],
		['x+y', ['x'], false],
		['x+y', ['x', 'y'], true],
		['x|y', ['y'], true],
	])('keeps a %s block given %j: %s', (condition, has, kept) => {
		expect(strip(block(condition), new Set(has)).includes('\nb\n')).toBe(kept);
	});

	it('refuses unbalanced markers', () => {
		expect(() => strip('// <feature:x>', new Set())).toThrow();
		expect(() => strip('// </feature>', new Set())).toThrow();
	});

	it('ignores a marker that is only mentioned', () => {
		const text = 'Tag it `<feature:x>`, like that.\nconst s = "// </feature>";';
		expect(strip(text, new Set())).toBe(text);
	});

	it('works inside markdown comments too', () => {
		const text = 'a\n<!-- <feature:x> -->\nb\n<!-- </feature> -->\nc';
		expect(strip(text, new Set())).toBe('a\nc');
		expect(strip(text, new Set(['x']))).toBe(text);
	});

	it('derives every spelling from one name', () => {
		expect(names('purchase-order')).toMatchObject({
			Name: 'PurchaseOrder',
			names: 'purchaseOrders',
			table: 'purchase_orders',
			path: 'purchase-orders',
		});
		expect(names('category').path).toBe('categories');
	});

	it.each(['Product', 'a b', 'user', '../x'])('refuses the name %j', (name) =>
		expect(() => names(name)).toThrow(),
	);
	it.each(['id:text', 'x:float', 'a:text,a:int', "a'b:text"])('refuses the fields %j', (spec) =>
		expect(() => parseFields(spec)).toThrow(),
	);
});
