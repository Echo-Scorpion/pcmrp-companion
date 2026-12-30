import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  // The solution builder checks the original sources and writes only
  // declaration copies into these two private build folders.
  globalIgnores([
    'dist',
    'src-tauri/target',
    'coverage',
    'src/pilot/generated',
    'src/service/generated',
    'tmp/type-catalog/',
    'tmp/type-runtime/',
  ]),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    rules: {
      // Allow _prefixed vars and rest-property omit pattern
      '@typescript-eslint/no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
        destructuredArrayIgnorePattern: '^_',
        ignoreRestSiblings: true,
      }],
      // React Compiler rules (compiler enabled via babel-plugin-react-compiler)
      'react-hooks/set-state-in-effect': 'error',
      'react-hooks/refs': 'error',
      'react-hooks/purity': 'error',
      'react-hooks/incompatible-library': 'warn',
      'react-hooks/preserve-manual-memoization': 'error',
      // Allow hook and utility co-exports with components
      'react-refresh/only-export-components': ['error', {
        allowConstantExport: true,
        allowExportNames: [
          'usePartTypes',
          'useSalesOrderContext',
          // SortableTable.tsx — filter/sort utilities co-exported with components
          'SortDir',
          'SortState',
          'NumericFilter',
          'ColumnFilterValue',
          'isNumericFilter',
          'FilterMap',
          'FilterableColumn',
          'filterItems',
          'activeFilterCount',
          'getUniqueValues',
          'useFilterState',
          'describeFilter',
          'useSortState',
          'sortItems',
          // useAerialContext.tsx
          'useAerialContext',
        ],
      }],
    },
  },
])
