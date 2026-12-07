#!/usr/bin/env node
/**
 * Writes dist/tokens.css (published as `@boutique/shared/tokens.css`) from the compiled design tokens,
 * so the register and the back office import the very values in src/design-tokens.ts. Runs after tsc
 * in `npm run build` (and so in `prepare`, when an app installs shared from GitHub).
 */
import { writeFileSync } from 'node:fs';

const { designTokensCss } = await import('../dist/design-tokens.js');
writeFileSync(new URL('../dist/tokens.css', import.meta.url), designTokensCss());
