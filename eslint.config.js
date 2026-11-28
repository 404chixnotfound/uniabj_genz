import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**'] },
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.recommended],
    rules: {
      eqeqeq: ['error', 'always'],
      'no-eval': 'error',
      'prefer-const': 'error',
    },
  },
  {
    // The world tests deliberately build invalid data.
    files: ['packages/*/test/**/*.ts'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    rules: { eqeqeq: ['error', 'always'], 'no-eval': 'error', 'prefer-const': 'error' },
  },
);
