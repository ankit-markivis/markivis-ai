import tseslint from 'typescript-eslint';

export default tseslint.config(...tseslint.configs.recommended, {
  ignores: ['.next', '.next-e2e', '.next-test','next-env.d.ts', 'node_modules', 'playwright-report', 'test-results'],
});
