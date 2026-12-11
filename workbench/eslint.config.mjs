import tsParser from '@typescript-eslint/parser';
import reactHooks from 'eslint-plugin-react-hooks';

const coreSafetyRules = {
  'no-constant-binary-expression': 'error',
  'no-debugger': 'error',
  'no-dupe-keys': 'error',
  'no-duplicate-case': 'error',
  'no-self-assign': 'error',
  'no-self-compare': 'error',
  'no-unreachable': 'error',
  'use-isnan': 'error',
  'valid-typeof': 'error',
};

export default [
  {
    ignores: ['dsh/*.mjs'],
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    linterOptions: {
      reportUnusedDisableDirectives: 'off',
    },
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
    },
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      ...coreSafetyRules,
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'react-hooks/refs': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "JSXOpeningElement[name.name='IsolatedDomainPanel'] JSXAttribute[name.name='payload'] > JSXExpressionContainer > CallExpression",
          message:
            'Memoize the payload prop passed to <IsolatedDomainPanel> with useMemo instead of calling a builder inline (CODING_STANDARDS.md).',
        },
        {
          selector:
            "JSXOpeningElement[name.name='IsolatedDomainPanel'] JSXAttribute[name.name='payload'] > JSXExpressionContainer > ObjectExpression",
          message:
            'Memoize the payload prop passed to <IsolatedDomainPanel> with useMemo instead of passing an inline object literal (CODING_STANDARDS.md).',
        },
        {
          selector:
            "CallExpression:matches([callee.name='createPortal'], [callee.property.name='createPortal']) MemberExpression[object.name='document'][property.name='body']",
          message:
            'Do not pass document.body directly to createPortal in workbench/src; resolve the enclosing ShadowRoot via resolvePortalContainer() so portals inherit Shadow DOM styles and theme tokens (CODING_STANDARDS.md).',
        },
      ],
    },
  },
  {
    files: ['dsh/**/*.js', 'dsh/client-src/**/*.mjs'],
    linterOptions: {
      reportUnusedDisableDirectives: 'off',
    },
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules: {
      ...coreSafetyRules,
    },
  },
];
