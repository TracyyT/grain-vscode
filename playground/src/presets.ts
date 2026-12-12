/** Editor themes for previewing. Colors follow each theme's published defaults. */
export type Token = 'plain' | 'keyword' | 'control' | 'string' | 'comment' | 'number' | 'function' | 'type' | 'variable';

export interface ThemePreset {
  name: string;
  background: string;
  foreground: string;
  lineNumber: string;
  tokens: Record<Token, string>;
}

export const THEMES: Record<string, ThemePreset> = {
  'dark-modern': {
    name: 'Dark Modern',
    background: '#1f1f1f', foreground: '#cccccc', lineNumber: '#6e7681',
    tokens: { plain: '#cccccc', keyword: '#569cd6', control: '#c586c0', string: '#ce9178', comment: '#6a9955', number: '#b5cea8', function: '#dcdcaa', type: '#4ec9b0', variable: '#9cdcfe' },
  },
  'light-modern': {
    name: 'Light Modern',
    background: '#ffffff', foreground: '#3b3b3b', lineNumber: '#6e7681',
    tokens: { plain: '#3b3b3b', keyword: '#0000ff', control: '#af00db', string: '#a31515', comment: '#008000', number: '#098658', function: '#795e26', type: '#267f99', variable: '#001080' },
  },
  'solarized-dark': {
    name: 'Solarized Dark',
    background: '#002b36', foreground: '#839496', lineNumber: '#586e75',
    tokens: { plain: '#839496', keyword: '#859900', control: '#859900', string: '#2aa198', comment: '#586e75', number: '#d33682', function: '#268bd2', type: '#b58900', variable: '#268bd2' },
  },
  monokai: {
    name: 'Monokai',
    background: '#272822', foreground: '#f8f8f2', lineNumber: '#90908a',
    tokens: { plain: '#f8f8f2', keyword: '#66d9ef', control: '#f92672', string: '#e6db74', comment: '#88846f', number: '#ae81ff', function: '#a6e22e', type: '#66d9ef', variable: '#f8f8f2' },
  },
  'quiet-light': {
    name: 'Quiet Light',
    background: '#f5f5f5', foreground: '#333333', lineNumber: '#6d705b',
    tokens: { plain: '#333333', keyword: '#4b83cd', control: '#4b83cd', string: '#448c27', comment: '#aaaaaa', number: '#ab6526', function: '#aa3731', type: '#7a3e9d', variable: '#7a3e9d' },
  },
};

const K = (t: string): [string, Token] => [t, 'keyword'];
const C = (t: string): [string, Token] => [t, 'control'];
const S = (t: string): [string, Token] => [t, 'string'];
const M = (t: string): [string, Token] => [t, 'comment'];
const N = (t: string): [string, Token] => [t, 'number'];
const F = (t: string): [string, Token] => [t, 'function'];
const T = (t: string): [string, Token] => [t, 'type'];
const V = (t: string): [string, Token] => [t, 'variable'];
const P = (t: string): [string, Token] => [t, 'plain'];

/** A short TypeScript file, pre-tokenised. */
export const SAMPLE: [string, Token][][] = [
  [M('// A rose is a single continuous surface, sampled as grain.')],
  [C('import'), P(' { '), V('createRose'), P(', '), V('GrainView'), P(' } '), C('from'), P(' '), S("'@grain/engine'"), P(';')],
  [],
  [K('const'), P(' '), V('view'), P(' = '), K('new'), P(' '), T('GrainView'), P('('), V('host'), P(', {')],
  [P('  '), V('shape'), P(': { '), V('particles'), P(': '), N('60000'), P(', '), V('bloom'), P(': '), N('0.62'), P(' },')],
  [P('  '), V('motion'), P(': { '), V('secondsPerTurn'), P(': '), N('30'), P(' },')],
  [P('});')],
  [],
  [M('/** Area-weighted sampling keeps the grain even across each petal. */')],
  [K('export'), P(' '), K('function'), P(' '), F('density'), P('('), V('x'), P(': '), T('number'), P(', '), V('theta'), P(': '), T('number'), P('): '), T('number'), P(' {')],
  [P('  '), K('const'), P(' '), V('seam'), P(' = '), V('Math'), P('.'), F('min'), P('('), V('frac'), P('('), V('theta'), P('), '), N('1'), P(' - '), F('frac'), P('('), V('theta'), P('));')],
  [P('  '), C('if'), P(' ('), V('x'), P(' > '), N('0.84'), P(') '), C('return'), P(' '), N('1'), P(' + '), N('2.6'), P(' * '), F('smoothstep'), P('('), N('0.84'), P(', '), N('1'), P(', '), V('x'), P(');')],
  [P('  '), C('return'), P(' '), N('1'), P(' + '), N('1.4'), P(' * ('), N('1'), P(' - '), F('smoothstep'), P('('), N('0'), P(', '), N('0.05'), P(', '), V('seam'), P('));')],
  [P('}')],
  [],
  [K('class'), P(' '), T('Garden'), P('<'), T('T'), P(' '), K('extends'), P(' '), T('Flower'), P('> {')],
  [P('  #'), V('items'), P(': '), T('T'), P('[] = [];')],
  [P('  '), F('plant'), P('('), V('item'), P(': '), T('T'), P('): '), K('this'), P(' { '), K('this'), P('.#'), V('items'), P('.'), F('push'), P('('), V('item'), P('); '), C('return'), P(' '), K('this'), P('; }')],
  [P('  '), K('get'), P(' '), F('size'), P('() { '), C('return'), P(' '), K('this'), P('.#'), V('items'), P('.'), V('length'), P('; }')],
  [P('}')],
  [],
  [K('export'), P(' '), K('default'), P(' '), K('new'), P(' '), T('Garden'), P('();')],
];
