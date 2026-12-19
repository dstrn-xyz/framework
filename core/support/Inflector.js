/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

const IRREGULAR_PLURALS = {
  person: 'people',
  man: 'men',
  woman: 'women',
  child: 'children',
  ox: 'oxen',
  foot: 'feet',
  tooth: 'teeth',
  goose: 'geese',
  mouse: 'mice',
  louse: 'lice',
  die: 'dice',
  datum: 'data',
  medium: 'media',
  criterion: 'criteria',
  phenomenon: 'phenomena',
  index: 'indices',
  matrix: 'matrices',
  vertex: 'vertices',
  appendix: 'appendices',
  cactus: 'cacti',
  fungus: 'fungi',
  nucleus: 'nuclei',
  syllabus: 'syllabi',
  focus: 'foci',
  radius: 'radii',
  stimulus: 'stimuli',
  crisis: 'crises',
  thesis: 'theses',
  analysis: 'analyses',
  basis: 'bases',
  diagnosis: 'diagnoses',
  parenthesis: 'parentheses',
  hypothesis: 'hypotheses',
  synopsis: 'synopses',
  axis: 'axes',
  oasis: 'oases',
  quiz: 'quizzes',
  bus: 'buses',
  gas: 'gases',
  lens: 'lenses',
  status: 'statuses',
  campus: 'campuses',
  virus: 'viruses',
  bonus: 'bonuses',
  canvas: 'canvases',
  atlas: 'atlases',
  bias: 'biases',
  nexus: 'nexuses',
  hero: 'heroes',
  potato: 'potatoes',
  tomato: 'tomatoes',
  echo: 'echoes',
  veto: 'vetoes',
  tornado: 'tornadoes',
  volcano: 'volcanoes',
  human: 'humans',
  german: 'germans',
  roman: 'romans',
  shaman: 'shamans'
};

const UNCOUNTABLE_WORDS = new Set([
  'equipment', 'information', 'rice', 'money', 'species', 'series', 'fish', 'sheep', 'deer', 'news', 'aircraft', 'corps', 'chaos'
]);

const COMPOUND_IRREGULARS = ['person', 'woman', 'man', 'child', 'tooth', 'foot', 'goose', 'mouse', 'louse'];

/**
 * convert a string to snake_case
 * @param {string} str - input string
 * @returns {string} snake_case string, empty for non string input
 */
function snakeCase(str) {
  if (!str || typeof str !== 'string') return '';
  return str
    .replace(/([a-z\d])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z\d]+)/g, '$1_$2')
    .toLowerCase();
}

/**
 * pluralize a lowercase english word
 * @param {string} word - singular word
 * @returns {string} plural word, lowercased, empty for non string input
 */
function pluralize(word) {
  if (!word || typeof word !== 'string') return '';
  const lower = word.toLowerCase();
  if (UNCOUNTABLE_WORDS.has(lower)) return lower;
  if (IRREGULAR_PLURALS[lower]) return IRREGULAR_PLURALS[lower];

  if (/(?:ies|ves|[a-z]es|[^aeious]s)$/i.test(lower)) {
    return lower;
  }

  for (const sing of COMPOUND_IRREGULARS) {
    if (lower.endsWith(sing) && lower.length > sing.length) {
      return lower.slice(0, -sing.length) + IRREGULAR_PLURALS[sing];
    }
  }

  if (lower.endsWith('ff')) {
    return lower + 's';
  }

  if (/(?:[aeo]l|[aeiou]r|[^d]ea|[aiu]fe?)f$/i.test(lower) || /ife$/i.test(lower)) {
    if (/ife$/i.test(lower)) return lower.slice(0, -3) + 'ives';
    return lower.slice(0, -1) + 'ves';
  }

  if (/[^aeiou]y$/i.test(lower)) {
    return lower.slice(0, -1) + 'ies';
  }

  if (/(?:s|ss|sh|ch|x|z)$/i.test(lower)) {
    return lower + 'es';
  }

  return lower + 's';
}

/**
 * infer a table name from a model or class name
 * @param {string} name - model or class name
 * @returns {string} snake_case pluralized table name, empty for non string input
 */
function inferTableName(name) {
  if (!name || typeof name !== 'string') return '';
  const snake = snakeCase(name);
  const parts = snake.split('_');
  const last = parts.pop();
  parts.push(pluralize(last));
  return parts.join('_');
}

/**
 * convert a string to PascalCase
 * @param {string} str - input string, underscores, hyphens and camelCase boundaries are split
 * @returns {string} PascalCase string, empty for non string input
 */
function pascalCase(str) {
  if (!str || typeof str !== 'string') return '';
  return str
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .split(/\s+/)
    .filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join('');
}

export {
  snakeCase,
  pascalCase,
  pluralize,
  inferTableName
};

export default {
  snakeCase,
  pascalCase,
  pluralize,
  inferTableName
};