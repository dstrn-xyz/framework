/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

export default class UtilityGenerator {
  static #SPACING_STEPS = [
  ['0', '0'],
  ['01', '.1em'],
  ['02', '.2em'],
  ['025', '.25em'],
  ['03', '.3em'],
  ['04', '.4em'],
  ['05', '.5em'],
  ['06', '.6em'],
  ['07', '.7em'],
  ['075', '.75em'],
  ['08', '.8em'],
  ['09', '.9em'],
  ['1', '1em'],
  ['125', '1.25em'],
  ['15', '1.5em'],
  ['175', '1.75em'],
  ['2', '2em'],
  ['25', '2.5em'],
  ['3', '3em'],
  ['4', '4em'],
  ['5', '5em'],
  ['6', '6em'],
  ['7', '7em'],
  ['8', '8em'],
  ['9', '9em'],
  ['10', '10em']
  ];

  static #PERCENT_STEPS = [
  ['0', '0'],
  ['05', '5%'],
  ['10', '10%'],
  ['15', '15%'],
  ['20', '20%'],
  ['25', '25%'],
  ['30', '30%'],
  ['35', '35%'],
  ['40', '40%'],
  ['45', '45%'],
  ['50', '50%'],
  ['55', '55%'],
  ['60', '60%'],
  ['65', '65%'],
  ['70', '70%'],
  ['75', '75%'],
  ['80', '80%'],
  ['85', '85%'],
  ['90', '90%'],
  ['95', '95%'],
  ['100', '100%']
  ];

  static #VIEWPORT_STEPS = ['05', '10', '15', '20', '25', '30', '35', '40', '45', '50', '55', '60', '65', '70', '75', '80', '85', '90', '95', '100'];

  static #SIZING_KEYWORDS = [
  ['auto', 'auto'],
  ['fit', 'fit-content'],
  ['min', 'min-content'],
  ['max', 'max-content']
  ];

  static #BORDER_RADIUS_STEPS = [
  ['0', '0'],
  ['01', '.1em'],
  ['02', '.2em'],
  ['025', '.25em'],
  ['03', '.3em'],
  ['04', '.4em'],
  ['05', '.5em'],
  ['06', '.6em'],
  ['07', '.7em'],
  ['075', '.75em'],
  ['08', '.8em'],
  ['09', '.9em'],
  ['1', '1em'],
  ['12', '1.2em'],
  ['125', '1.25em'],
  ['13', '1.3em'],
  ['14', '1.4em'],
  ['15', '1.5em'],
  ['16', '1.6em'],
  ['17', '1.7em'],
  ['175', '1.75em'],
  ['18', '1.8em'],
  ['19', '1.9em'],
  ['2', '2em']
  ];

  static #FONT_SIZE_STEPS = [
  ['005', '.05em'],
  ['01', '.1em'],
  ['015', '.15em'],
  ['02', '.2em'],
  ['025', '.25em'],
  ['03', '.3em'],
  ['035', '.35em'],
  ['04', '.4em'],
  ['045', '.45em'],
  ['05', '.5em'],
  ['055', '.55em'],
  ['06', '.6em'],
  ['065', '.65em'],
  ['07', '.7em'],
  ['075', '.75em'],
  ['08', '.8em'],
  ['085', '.85em'],
  ['09', '.9em'],
  ['095', '.95em'],
  ['1', '1em'],
  ['11', '1.1em'],
  ['115', '1.15em'],
  ['12', '1.2em'],
  ['125', '1.25em'],
  ['13', '1.3em'],
  ['14', '1.4em'],
  ['15', '1.5em'],
  ['16', '1.6em'],
  ['17', '1.7em'],
  ['175', '1.75em'],
  ['18', '1.8em'],
  ['19', '1.9em'],
  ['2', '2em'],
  ['3', '3em'],
  ['4', '4em'],
  ['5', '5em'],
  ['6', '6em'],
  ['7', '7em'],
  ['8', '8em'],
  ['9', '9em'],
  ['10', '10em']
  ];

  static #appendSpacing(rules) {
    const marginConfigs = [
      ['m', ['margin']],
      ['mt', ['margin-top']],
      ['mb', ['margin-bottom']],
      ['ml', ['margin-left']],
      ['mr', ['margin-right']],
      ['mx', ['margin-left', 'margin-right']],
      ['my', ['margin-top', 'margin-bottom']]
    ];

    for (const [prefix, props] of marginConfigs) {
      for (const [step, val] of UtilityGenerator.#SPACING_STEPS) {
        const body = props.map(p => `${p}: ${val} !important;`).join(' ');
        rules.push(`.${prefix}-${step} { ${body} }`);
      }
      const autoBody = props.map(p => `${p}: auto !important;`).join(' ');
      rules.push(`.${prefix}-auto { ${autoBody} }`);
    }

    const paddingConfigs = [
      ['p', ['padding']],
      ['pt', ['padding-top']],
      ['pb', ['padding-bottom']],
      ['pl', ['padding-left']],
      ['pr', ['padding-right']],
      ['px', ['padding-left', 'padding-right']],
      ['py', ['padding-top', 'padding-bottom']]
    ];

    for (const [prefix, props] of paddingConfigs) {
      for (const [step, val] of UtilityGenerator.#SPACING_STEPS) {
        const body = props.map(p => `${p}: ${val} !important;`).join(' ');
        rules.push(`.${prefix}-${step} { ${body} }`);
      }
    }

    const gapConfigs = [
      ['g', 'gap'],
      ['gx', 'column-gap'],
      ['gy', 'row-gap']
    ];

    for (const [prefix, prop] of gapConfigs) {
      for (const [step, val] of UtilityGenerator.#SPACING_STEPS) {
        rules.push(`.${prefix}-${step} { ${prop}: ${val}; }`);
      }
    }
  }

  static #appendSizing(rules) {
    const sizingTargets = [
      ['w', 'width'],
      ['min-w', 'min-width'],
      ['max-w', 'max-width'],
      ['h', 'height'],
      ['min-h', 'min-height'],
      ['max-h', 'max-height']
    ];

    for (const [prefix, prop] of sizingTargets) {
      for (const [step, val] of UtilityGenerator.#PERCENT_STEPS) {
        rules.push(`.${prefix}-${step} { ${prop}: ${val}; }`);
      }
      for (const step of UtilityGenerator.#VIEWPORT_STEPS) {
        rules.push(`.${prefix}-${step}svh { ${prop}: ${step}svh; }`);
        rules.push(`.${prefix}-${step}vw { ${prop}: ${step}vw; }`);
      }
      for (const [step, val] of UtilityGenerator.#SPACING_STEPS) {
        if (step === '0') continue;
        rules.push(`.${prefix}-${step}em { ${prop}: ${val}; }`);
      }
      for (const [key, val] of UtilityGenerator.#SIZING_KEYWORDS) {
        rules.push(`.${prefix}-${key} { ${prop}: ${val}; }`);
      }
    }
  }

  static #appendPositioning(rules) {
    rules.push('.inset-0 { top: 0; right: 0; bottom: 0; left: 0; }');

    const sides = ['top', 'bottom', 'left', 'right'];
    for (const side of sides) {
      for (const [step, val] of UtilityGenerator.#PERCENT_STEPS) {
        if (step === '0') {
          rules.push(`.${side}-0 { ${side}: 0; }`);
        } else if (step === '50') {
          rules.push(`.${side}-50 { ${side}: 50% !important; }`);
        } else {
          rules.push(`.${side}-${step} { ${side}: ${val}; }`);
        }
      }
      for (let i = 1; i <= 10; i++) {
        rules.push(`.${side}-${i}em { ${side}: ${i}em; }`);
      }
    }
  }

  static #appendBorderRadius(rules) {
    rules.push('.bdr { border-radius: var(--base-radius) !important; }');
    rules.push('.bdr-circle { border-radius: 50% !important; }');
    for (const [step, val] of UtilityGenerator.#BORDER_RADIUS_STEPS) {
      rules.push(`.bdr-${step} { border-radius: ${val} !important; }`);
    }
  }

  static #appendFontSizes(rules) {
    for (const [step, val] of UtilityGenerator.#FONT_SIZE_STEPS) {
      const isSubOrOne = step.startsWith('0') || step === '1';
      const imp = isSubOrOne ? ' !important' : '';
      rules.push(`.fs-${step} { font-size: ${val}${imp}; }`);
    }
  }

  static #appendOpacity(rules) {
    for (const [step] of UtilityGenerator.#PERCENT_STEPS) {
      const num = Number(step);
      const val = num === 0 ? '0' : (num === 100 ? '1' : (num / 100).toFixed(2).replace(/\.?0+$/, ''));
      rules.push(`.opacity-${step} { opacity: ${val}; }`);
    }
  }

  static #appendOrder(rules) {
    for (let i = 1; i <= 5; i++) {
      rules.push(`.order-${i} { order: ${i} !important; }`);
    }
    rules.push('.order-first { order: -9999 !important; }');
    rules.push('.order-last { order: 9999 !important; }');
    rules.push('.order-none { order: 0 !important; }');
  }

  static generate() {
    const rules = [];
    UtilityGenerator.#appendSpacing(rules);
    UtilityGenerator.#appendSizing(rules);
    UtilityGenerator.#appendPositioning(rules);
    UtilityGenerator.#appendBorderRadius(rules);
    UtilityGenerator.#appendFontSizes(rules);
    UtilityGenerator.#appendOpacity(rules);
    UtilityGenerator.#appendOrder(rules);
    return rules.join('\n');
  }
}