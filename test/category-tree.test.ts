import { describe, expect, it } from 'vitest';
import { CATEGORY_MAX_DEPTH, CategoryInputSchema, CategorySchema, categoryDescendants, categoryParentProblem, categoryPlaces } from '../src/inventory.js';

// A made-up tree: Clothing > Dresses > Maxi, Clothing > Tops; Home (top level).
const tree = [
  { id: 'c', name: 'Clothing', parentId: null },
  { id: 'd', name: 'Dresses', parentId: 'c' },
  { id: 'm', name: 'Maxi', parentId: 'd' },
  { id: 't', name: 'Tops', parentId: 'c' },
  { id: 'h', name: 'Home' },
];

describe('the category tree (G-20)', () => {
  it('says where each category sits: its top-level category, its path and its depth', () => {
    const places = categoryPlaces(tree);
    expect(places.get('m')).toEqual({ topId: 'c', names: ['Clothing', 'Dresses', 'Maxi'], depth: 3 });
    expect(places.get('t')).toEqual({ topId: 'c', names: ['Clothing', 'Tops'], depth: 2 });
    expect(places.get('c')).toEqual({ topId: 'c', names: ['Clothing'], depth: 1 });
    expect(places.get('h')).toEqual({ topId: 'h', names: ['Home'], depth: 1 });
  });

  it('stops at a parent that is missing or at a loop instead of walking forever', () => {
    const places = categoryPlaces([
      { id: 'a', name: 'A', parentId: 'gone' },
      { id: 'x', name: 'X', parentId: 'y' },
      { id: 'y', name: 'Y', parentId: 'x' },
    ]);
    expect(places.get('a')).toEqual({ topId: 'a', names: ['A'], depth: 1 });
    expect(places.get('x')).toEqual({ topId: 'y', names: ['Y', 'X'], depth: 2 });
    expect(
      categoryDescendants(
        [
          { id: 'x', name: 'X', parentId: 'y' },
          { id: 'y', name: 'Y', parentId: 'x' },
        ],
        'x',
      ),
    ).toEqual(new Set(['y']));
  });

  it('finds every category under one, at any depth', () => {
    expect(categoryDescendants(tree, 'c')).toEqual(new Set(['d', 'm', 't']));
    expect(categoryDescendants(tree, 'd')).toEqual(new Set(['m']));
    expect(categoryDescendants(tree, 'h')).toEqual(new Set());
  });

  it('refuses a parent that would make a loop or a tree too deep, and allows the rest', () => {
    expect(categoryParentProblem(tree, 'c', 'c')).toBe('A category can’t sit under itself.');
    expect(categoryParentProblem(tree, 'c', 'm')).toBe('A category can’t sit under one of its own sub-categories.');
    expect(categoryParentProblem(tree, 'h', 'm')).toBeNull();
    expect(categoryParentProblem(tree, 'new', 'm')).toBeNull();
    // A chain as deep as allowed: nothing more goes under its last one, and a branch can't push it past.
    const chain = Array.from({ length: CATEGORY_MAX_DEPTH }, (_, i) => ({ id: `l${i}`, name: `L${i}`, parentId: i ? `l${i - 1}` : null }));
    const last = `l${CATEGORY_MAX_DEPTH - 1}`;
    expect(categoryParentProblem(chain, 'new', last)).toBe(`Categories go at most ${CATEGORY_MAX_DEPTH} levels deep.`);
    // Clothing's branch takes three levels (Clothing > Dresses > Maxi): it fits under level 3, not level 4.
    expect(categoryParentProblem([...chain, ...tree], 'c', `l${CATEGORY_MAX_DEPTH - 3}`)).toBe(`Categories go at most ${CATEGORY_MAX_DEPTH} levels deep.`);
    expect(categoryParentProblem([...chain, ...tree], 'c', `l${CATEGORY_MAX_DEPTH - 4}`)).toBeNull();
  });

  it('keeps a category’s parent optional, so older clients and records still read', () => {
    expect(CategorySchema.parse({ id: 'a', name: 'A', active: true, productCount: 0 }).parentId).toBeUndefined();
    expect(CategorySchema.parse({ id: 'a', name: 'A', active: true, productCount: 0, parentId: null }).parentId).toBeNull();
    expect(CategoryInputSchema.parse({ name: 'A' })).toEqual({ name: 'A', active: true });
    expect(CategoryInputSchema.parse({ name: 'A', parentId: 'c' }).parentId).toBe('c');
    expect(CategoryInputSchema.safeParse({ name: 'A', parentId: '' }).success).toBe(false);
  });
});
