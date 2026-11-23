const superscripts: Record<string, string> = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
  '+': '⁺', '-': '⁻', '=': '⁼', '(': '⁽', ')': '⁾',
  a: 'ᵃ', b: 'ᵇ', c: 'ᶜ', d: 'ᵈ', e: 'ᵉ', i: 'ⁱ', n: 'ⁿ', t: 'ᵗ',
  '*': '*', ',': ',', '†': '†',
};
const subscripts: Record<string, string> = {
  '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉',
  '+': '₊', '-': '₋', '=': '₌', '(': '₍', ')': '₎',
  a: 'ₐ', e: 'ₑ', i: 'ᵢ', o: 'ₒ', t: 'ₜ', h: 'ₕ', r: 'ᵣ', u: 'ᵤ', v: 'ᵥ', x: 'ₓ',
};

const bareCommands: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
  theta: 'θ', vartheta: 'θ', lambda: 'λ', mu: 'μ', nu: 'ν', pi: 'π', rho: 'ρ',
  sigma: 'σ', tau: 'τ', phi: 'φ', varphi: 'φ', omega: 'ω', eta: 'η', kappa: 'κ',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Sigma: 'Σ', Pi: 'Π', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  infty: '∞', sum: 'Σ', prod: 'Π', int: '∫', partial: '∂', nabla: '∇', emptyset: '∅',
  cdot: '·', ldots: '…', dots: '…', cdots: '⋯', times: '×', sim: '~', mid: '|',
  leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈', equiv: '≡',
  to: '→', rightarrow: '→', leftarrow: '←', forall: '∀', exists: '∃', in: '∈',
  subset: '⊂', cup: '∪', cap: '∩', pm: '±', mp: '∓',
  lfloor: '⌊', rfloor: '⌋', langle: '⟨', rangle: '⟩',
  quad: ' ', qquad: ' ', dagger: '†', star: '*',
  max: 'max', min: 'min', log: 'log', exp: 'exp', sin: 'sin', cos: 'cos', ell: 'ℓ',
};

const argCommands = new Set([
  'mathrm', 'mathbf', 'mathcal', 'mathbb', 'text', 'operatorname', 'boldsymbol', 'bm',
  'hat', 'widehat', 'tilde', 'widetilde', 'bar', 'overline', 'vec', 'dot', 'ddot',
]);

function mapChars(input: string, table: Record<string, string>): string {
  return [...input].map((char) => table[char] ?? char).join('');
}

function scriptOf(body: string, table: Record<string, string>, mark: string): string {
  const compact = body.replace(/\s+/g, '');
  const chars = [...compact];
  if (chars.length && chars.every((char) => char in table)) return mapChars(compact, table);
  if (compact.length <= 16) return `${mark}${compact}`;
  return compact;
}

function cleanLatex(input: string): string {
  let text = String(input || '').replace(/\\([{}])/g, '$1');
  text = text.replace(/\\\\/g, '\n');
  text = text.split('\n').map((line) => (line.includes('\\') ? line.replace(/&/g, ' ') : line)).join('\n');
  text = text.replace(/\\begin\{array\}\s*\{[^{}]*\}/g, '');
  text = text.replace(/\\begin\{[^}]+\}/g, '');
  text = text.replace(/\\end\{[^}]+\}/g, '');
  text = text.replace(/\\tag\s*\{([^{}]*)\}/g, ' ($1)');
  text = text.replace(/\\tag\s*(\d+)/g, ' ($1)');
  text = text.replace(/\\(?:left|right|big|Big|bigg|Bigg)\s*([()[\]|./])/g, '$1');
  text = text.replace(/\\(?:left|right|big|Big|bigg|Bigg)\s*/g, '');
  text = text.replace(/\\\|/g, '‖');
  text = text.replace(/\\[,;:!]/g, ' ');
  text = text.replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)');
  text = text.replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)');

  for (let round = 0; round < 8; round += 1) {
    const next = text
      .replace(/\\([A-Za-z]+)\*?\s*\{([^{}]*)\}/g, (full, name: string, arg: string) => (argCommands.has(name) ? arg : full))
      .replace(/\\([A-Za-z]+)\*?/g, (full, name: string) => (name in bareCommands ? bareCommands[name] : full));
    if (next === text) break;
    text = next;
  }

  text = text.replace(/\\([A-Za-z]+)/g, '$1');
  text = text.replace(/[ \t]+([_^])/g, '$1').replace(/([_^])[ \t]+/g, '$1');
  for (let round = 0; round < 6; round += 1) {
    const next = text
      .replace(/_\s*\{([^{}]*)\}/g, (_match, body: string) => scriptOf(body, subscripts, '_'))
      .replace(/\^\s*\{([^{}]*)\}/g, (_match, body: string) => scriptOf(body, superscripts, '^'));
    if (next === text) break;
    text = next;
  }
  text = text.replace(/_\s+([A-Za-z0-9]+)/g, '_$1');
  text = text.replace(/\^\s+([A-Za-z0-9]+)/g, '^$1');
  text = text.replace(/_([A-Za-z0-9])(?![A-Za-z0-9])/g, (match, char: string) => (char in subscripts ? subscripts[char] : match));
  text = text.replace(/\^([A-Za-z0-9])(?![A-Za-z0-9])/g, (match, char: string) => (char in superscripts ? superscripts[char] : match));
  text = text.replace(/\{([\srlc|]+)\}/g, '');
  text = text.replace(/[{}]/g, '');
  return text.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+\n/g, '\n').trim();
}

export function readableMath(content: string): string {
  const withDelimited = String(content || '')
    .replace(/\$\$([\s\S]+?)\$\$/g, (_match, tex: string) => cleanLatex(tex))
    .replace(/(?<!\\)\$([^$\n]+)\$/g, (match, tex: string) => (/[\\^_{}]/.test(tex) ? cleanLatex(tex) : match));
  return cleanLatex(withDelimited);
}
