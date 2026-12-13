import reactHooks from 'eslint-plugin-react-hooks';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import globals from 'globals';

// Minimal flat config. Hooks rules and accessibility rules for the front-end in src/.
// Accessibility: every jsx-a11y rule runs at the severity (and with the options) of the plugin's own "recommended" set, i.e. as an ERROR.
// The first version of this file kept only the rule names and turned them all into warnings, which dropped the options and let 38
// findings pile up; the findings are fixed now and the rules fail the lint again. Exhaustive-deps stays a warning.
const recommended=jsxA11y.flatConfigs.recommended.rules;

// control-has-associated-label is "off" in the plugin's recommended set. Here it is an error for everything the plugin can prove
// (buttons, links, switches, tabs, dialogs, alerts...). The options are the plugin's own: <input>/<textarea>/<audio>/<video>... are ignored
// because their name legitimately comes from a <label for>/wrapping <label>/<Field>, which a per-element rule cannot see.
// The local rule below closes exactly that gap: a form control must sit inside a <label>/<Field> or carry aria-label/aria-labelledby.
const controlOptions=recommended['jsx-a11y/control-has-associated-label'][1];

const hasProp=(node,name)=>node.attributes.some(attribute=>attribute.type==='JSXAttribute'&&attribute.name?.name===name);
const propValue=(node,name)=>node.attributes.find(attribute=>attribute.type==='JSXAttribute'&&attribute.name?.name===name)?.value?.value;
const labelledControl={
  meta:{type:'problem',schema:[],messages:{missing:'<{{tag}}> has no accessible name: put it inside <Field label=...>/<label>, or give it aria-label/aria-labelledby.'}},
  create(context){
    return {
      JSXOpeningElement(node){
        const tag=node.name.type==='JSXIdentifier'?node.name.name:'';
        if(!['input','select','textarea'].includes(tag))return;
        if(tag==='input'&&['hidden','submit','button','reset','image'].includes(propValue(node,'type')))return;
        if(hasProp(node,'aria-label')||hasProp(node,'aria-labelledby'))return;
        const wrapped=context.sourceCode.getAncestors(node).some(ancestor=>ancestor.type==='JSXElement'&&ancestor.openingElement.name.type==='JSXIdentifier'&&['label','Field'].includes(ancestor.openingElement.name.name));
        if(!wrapped)context.report({node,messageId:'missing',data:{tag}});
      }
    };
  }
};

export default [
  {ignores:['dist/**','node_modules/**','server/**','tests/**','data-local/**','public/**']},
  {
    files:['src/**/*.{js,jsx}','vite.config.js'],
    languageOptions:{ecmaVersion:'latest',sourceType:'module',parserOptions:{ecmaFeatures:{jsx:true}},globals:{...globals.browser}},
    plugins:{'react-hooks':reactHooks,'jsx-a11y':jsxA11y,'motobot':{rules:{'labelled-control':labelledControl}}},
    rules:{
      'react-hooks/rules-of-hooks':'error',
      'react-hooks/exhaustive-deps':'warn',
      ...recommended, // every jsx-a11y rule at the plugin's recommended severity (error) and options
      'jsx-a11y/control-has-associated-label':['error',controlOptions],
      // A toggle's text lives in <label><input/><span><b>text</b><small>hint</small></span></label>: the text is three levels deep.
      'jsx-a11y/label-has-associated-control':['error',{assert:'either',depth:3}],
      // "Clique aqui" and friends are not a link name (a screen reader lists links out of context).
      'jsx-a11y/anchor-ambiguous-text':['error',{words:['clique aqui','clique','aqui','saiba mais','leia mais','link','veja mais']}],
      'motobot/labelled-control':'error',
      'jsx-a11y/label-has-for':'off', // deprecated; label-has-associated-control covers it
      'no-undef':'error',
      'no-dupe-keys':'error',
      'no-unreachable':'error'
    }
  }
];
