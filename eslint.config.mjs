import jsdoc from 'eslint-plugin-jsdoc';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'out/**', 'node_modules/**', '*.mjs'] },
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts', 'test/**/*.ts'],
    rules: {
      curly: 'warn',
      eqeqeq: 'warn',
      'no-throw-literal': 'warn',
      '@typescript-eslint/naming-convention': [
        'warn',
        { selector: 'import', format: ['camelCase', 'PascalCase'] },
      ],
    },
  },
  {
    // Google style: every function has a JSDoc comment with @param and @return (no types, TypeScript has them).
    files: ['src/**/*.ts', 'test/**/*.ts'],
    plugins: { jsdoc },
    rules: {
      'jsdoc/require-jsdoc': [
        'error',
        {
          publicOnly: false,
          require: { FunctionDeclaration: true, MethodDefinition: true, ArrowFunctionExpression: true, FunctionExpression: true, ClassDeclaration: false },
          contexts: ['TSMethodSignature'],
          checkConstructors: true,
          checkGetters: true,
          checkSetters: true,
        },
      ],
      'jsdoc/require-param': ['error', { checkDestructured: false }],
      'jsdoc/require-param-description': 'error',
      'jsdoc/require-returns': ['error', { forceReturnsWithAsync: false }],
      'jsdoc/require-returns-description': 'error',
      'jsdoc/check-param-names': 'error',
      'jsdoc/no-types': 'error',
      'jsdoc/require-description': 'error',
    },
  },
  {
    // The extension never starts programs or uses the network; keep it that way.
    files: ['src/**/*.ts'],
    rules: {
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['child_process', 'node:child_process', 'worker_threads', 'node:worker_threads', 'vm', 'node:vm'], message: 'Kill My Port must not start programs or run code.' },
            { group: ['net', 'node:net', 'http', 'node:http', 'https', 'node:https', 'dgram', 'node:dgram', 'tls', 'node:tls', 'dns', 'node:dns'], message: 'Kill My Port must not use the network.' },
          ],
        },
      ],
    },
  },
  {
    // The safety logic must stay testable without an editor.
    files: ['src/scanner.ts', 'src/ownership.ts', 'src/safety.ts', 'src/stopper.ts', 'src/types.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [{ name: 'vscode', message: 'Keep this module free of VS Code imports so it can be unit tested.' }],
          patterns: [
            { group: ['child_process', 'node:child_process', 'worker_threads', 'node:worker_threads', 'vm', 'node:vm'], message: 'Kill My Port must not start programs or run code.' },
            { group: ['net', 'node:net', 'http', 'node:http', 'https', 'node:https', 'dgram', 'node:dgram', 'tls', 'node:tls', 'dns', 'node:dns'], message: 'Kill My Port must not use the network.' },
          ],
        },
      ],
    },
  },
);
