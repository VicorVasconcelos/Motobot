import reactHooks from 'eslint-plugin-react-hooks';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import globals from 'globals';

// Minimal flat config. Hooks rules and accessibility rules for the front-end in src/.
// Legacy accessibility findings are warnings; the hooks rules are errors (exhaustive-deps is a warning).
const a11yWarnings=Object.fromEntries(Object.keys(jsxA11y.flatConfigs.recommended.rules).map(rule=>[rule,'warn']));

export default [
  {ignores:['dist/**','node_modules/**','server/**','tests/**','data-local/**','public/**']},
  {
    files:['src/**/*.{js,jsx}','vite.config.js'],
    languageOptions:{ecmaVersion:'latest',sourceType:'module',parserOptions:{ecmaFeatures:{jsx:true}},globals:{...globals.browser}},
    plugins:{'react-hooks':reactHooks,'jsx-a11y':jsxA11y},
    rules:{
      'react-hooks/rules-of-hooks':'error',
      'react-hooks/exhaustive-deps':'warn',
      ...a11yWarnings,
      'jsx-a11y/label-has-for':'off', // deprecated; label-has-associated-control covers it
      'no-undef':'error',
      'no-dupe-keys':'error',
      'no-unreachable':'error'
    }
  }
];
